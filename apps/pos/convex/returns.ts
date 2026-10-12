import { v } from "convex/values";
import {
  invoiceClassOfVoucherType,
  isCreditNoteType,
  priceReturn,
  returnedItems,
  returnedQuantities,
  VOUCHER_TYPE_BY_CLASS,
} from "@arca-sdk/core/invoice";
import { productSalesKey } from "@arca-sdk/core/analytics";
import { dayRangeAtOffset, isIsoDate } from "@arca-sdk/core/format";
import { applyRollups, assertValidUtcOffset } from "./analytics";
import { requireOrg, requireOrgId } from "./auth";
import { creditNotesOf, HISTORY_DAY_LIMIT, restoreStock } from "./invoices";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { paymentMethodValidator } from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

/**
 * Returns: a customer brings back some of what a ticket sold. An invoiced
 * ticket is credited with a nota de crédito (an `invoices` row with
 * `annulsId`, emitted through ARCA by src/server/functions.ts); a ticket
 * without invoice gets a devolución (a `sales` row with `returnedSaleId`,
 * recorded here). Both point back at the ticket line by line, so what a
 * ticket still has to give back is always the sold count minus the sum of
 * its returns.
 */

/** Which ticket a return is about. */
export const returnableRefValidator = v.union(
  v.object({ kind: v.literal("invoice"), id: v.id("invoices") }),
  v.object({ kind: v.literal("sale"), id: v.id("sales") }),
);

/** Every devolución recorded against one sale. */
async function returnsOf(ctx: QueryCtx, orgId: string, id: Id<"sales">) {
  return await ctx.db
    .query("sales")
    .withIndex("by_org_returned", (q) =>
      q.eq("orgId", orgId).eq("returnedSaleId", id),
    )
    .collect();
}

/**
 * An invoiced ticket as a return needs it: its lines with how many units of
 * each were already credited by earlier notas de crédito. Null when the
 * invoice is not the caller's, was not approved, is itself an NC, or has no
 * line detail to give back.
 */
async function returnableInvoice(
  ctx: QueryCtx,
  orgId: string,
  id: Id<"invoices">,
) {
  const row = await ctx.db.get(id);
  if (
    !row ||
    row.orgId !== orgId ||
    row.status !== "approved" ||
    isCreditNoteType(row.voucherType) ||
    !invoiceClassOfVoucherType(row.voucherType) ||
    !row.items ||
    row.items.length === 0
  ) {
    return null;
  }
  const returns = await creditNotesOf(ctx, orgId, row._id);
  return {
    row,
    items: row.items,
    returned: returnedQuantities(
      row.items.length,
      returns.map((nc) => ({ items: nc.items ?? [] })),
    ),
  };
}

/**
 * A non-invoiced ticket as a return needs it: its lines with how many
 * units of each were already given back. Null when the sale is not the
 * caller's, is itself a devolución, has no lines, got a factura afterwards
 * (then the return is that factura's nota de crédito), or is still waiting
 * on one: a devolución would close it to the factura (see invoiceableSale)
 * that ARCA may already hold, so the factura is settled first.
 */
async function returnableSale(ctx: QueryCtx, orgId: string, id: Id<"sales">) {
  const row = await ctx.db.get(id);
  if (
    !row ||
    row.orgId !== orgId ||
    row.returnedSaleId !== undefined ||
    row.invoiceId !== undefined ||
    row.pendingInvoice !== undefined ||
    row.items.length === 0
  ) {
    return null;
  }
  const returns = await returnsOf(ctx, orgId, row._id);
  return {
    row,
    items: row.items,
    returned: returnedQuantities(row.items.length, returns),
  };
}

/** Each line with the units its earlier returns already gave back. */
function withReturned<Item>(items: readonly Item[], returned: readonly number[]) {
  return items.map((item, index) => ({
    ...item,
    returnedQuantity: returned[index] ?? 0,
  }));
}

/**
 * What one ticket still has to give back, line by line, for the return
 * dialog and for the server function that prices a return before asking
 * ARCA for the nota de crédito. Null when there is no such ticket to
 * return (see returnableTicket).
 */
export const getReturnable = query({
  args: { ref: returnableRefValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    if (args.ref.kind === "sale") {
      const ticket = await returnableSale(ctx, orgId, args.ref.id);
      if (!ticket) return null;
      return {
        createdAt: ticket.row.createdAt,
        paymentMethod: ticket.row.paymentMethod,
        items: withReturned(ticket.items, ticket.returned),
      };
    }
    const ticket = await returnableInvoice(ctx, orgId, args.ref.id);
    if (!ticket) return null;
    const row = ticket.row;
    return {
      createdAt: row.createdAt,
      paymentMethod: row.paymentMethod,
      items: withReturned(ticket.items, ticket.returned),
      /**
       * The fiscal identity of the invoice: what the nota de crédito
       * references (CbtesAsoc) and copies (the receiver, rule 811).
       */
      invoice: {
        environment: row.environment,
        cuit: row.cuit,
        pointOfSale: row.pointOfSale,
        voucherType: row.voucherType,
        voucherNumber: row.voucherNumber,
        receptorDocTipo: row.receptorDocTipo,
        receptorDocNro: row.receptorDocNro,
        receptorCondicionIVAId: row.receptorCondicionIVAId,
      },
    };
  },
});

/**
 * Records a devolución against a non-invoiced sale: the money given back,
 * the lines returned (each pointing at its line on the sale), the stock
 * restored when the goods are fit for sale, and the rollups reduced.
 * Everything happens in one transaction, so two returns of the same sale
 * cannot both take the last unit: the second one reads the first.
 *
 * Idempotent on `operationId`, like recordSale: a replay returns the
 * devolución already recorded for that key.
 */
export const recordSaleReturn = mutation({
  args: {
    saleId: v.id("sales"),
    createdAt: v.number(),
    lines: v.array(v.object({ line: v.number(), quantity: v.number() })),
    /** Whether the returned units go back to stock. */
    restock: v.boolean(),
    /** How the money went back to the customer. */
    paymentMethod: v.optional(paymentMethodValidator),
    operationId: v.string(),
    utcOffsetMinutes: v.number(),
  },
  handler: async (ctx, args) => {
    const { orgId, userId } = await requireOrg(ctx);
    assertValidUtcOffset(args.utcOffsetMinutes);
    const existing = await ctx.db
      .query("sales")
      .withIndex("by_org_operation", (q) =>
        q.eq("orgId", orgId).eq("operationId", args.operationId),
      )
      .first();
    if (existing) return existing;

    const ticket = await returnableSale(ctx, orgId, args.saleId);
    if (!ticket) throw new Error("No se encontró el ticket a devolver.");
    const priced = priceReturn(ticket.items, ticket.returned, args.lines);
    const items = returnedItems(ticket.items, priced.lines);

    const returnId = await ctx.db.insert("sales", {
      orgId,
      createdBy: userId,
      createdAt: args.createdAt,
      totalCents: priced.totalCents,
      paymentMethod: args.paymentMethod,
      items,
      returnedSaleId: ticket.row._id,
      restocked: args.restock,
      operationId: args.operationId,
      rolledUpAt: Date.now(),
    });
    if (args.restock) {
      await restoreStock(ctx, orgId, items, { saleId: returnId });
    }
    await applyRollups(
      ctx,
      orgId,
      {
        createdAt: args.createdAt,
        utcOffsetMinutes: args.utcOffsetMinutes,
        items,
        totalCents: priced.totalCents,
        invoiced: false,
        paymentMethod: args.paymentMethod,
      },
      -1,
      { countTicket: false },
    );
    return (await ctx.db.get(returnId))!;
  },
});

/**
 * What became of the request sent under `operationId`, for an exchange
 * whose answer never reached the register: its return (see
 * Exchange.attempt in src/lib/returns.ts) or the sale that follows it (see
 * Exchange.charge).
 *
 * - "recorded": a devolución or a ticket (one left waiting on its factura
 *   too), or an approved nota de crédito or factura, is stored under the
 *   key; sending it again replays it.
 * - "pending": a voucher was claimed and ARCA may hold it (its answer was
 *   lost, or it is still on its way); sending it again settles it.
 * - "none": nothing is stored or in flight under the key.
 */
export const returnStateByOperation = query({
  args: { operationId: v.string() },
  handler: async (ctx, args): Promise<"recorded" | "pending" | "none"> => {
    const orgId = await requireOrgId(ctx);
    const devolucion = await ctx.db
      .query("sales")
      .withIndex("by_org_operation", (q) =>
        q.eq("orgId", orgId).eq("operationId", args.operationId),
      )
      .first();
    if (devolucion) return "recorded";
    const claim = await ctx.db
      .query("invoiceOperations")
      .withIndex("by_org_operation", (q) =>
        q.eq("orgId", orgId).eq("operationId", args.operationId),
      )
      .first();
    if (!claim) return "none";
    if (claim.status !== "recorded") return "pending";
    const creditNote = claim.invoiceId && (await ctx.db.get(claim.invoiceId));
    return creditNote && creditNote.status === "approved" ? "recorded" : "none";
  },
});

/* -------------------------------------------------------------------------
 * Finding the sale a customer brings something back from, at the register:
 * by the code printed on its ticket, by its factura's number, or by a
 * product it sold (see FindSaleDialog).
 * ------------------------------------------------------------------------- */

/** Tickets a search found, as the lists carry them (see mergeReceipts). */
interface FoundTickets {
  invoices: Doc<"invoices">[];
  sales: Doc<"sales">[];
}

/** Most tickets a search lists. */
const FOUND_LIMIT = 10;

/**
 * Most ticket rows one product search reads across the days it walks. It
 * always finishes the day it is on, then stops and says which day to go on
 * from, so a busy shop's search stays within a query's limits.
 */
const PRODUCT_SEARCH_READ_BUDGET = 4000;

/** Facturas (A, A con leyenda, B, C): the vouchers a return gives back. */
const FACTURA_TYPES = Object.values(VOUCHER_TYPE_BY_CLASS);

/** A factura a return can start from: approved, not a nota de crédito. */
function isFactura(row: Doc<"invoices">) {
  return (
    row.status === "approved" &&
    !isCreditNoteType(row.voucherType) &&
    invoiceClassOfVoucherType(row.voucherType) !== undefined
  );
}

/**
 * Where a sale is for a return: a ticket that got its factura afterwards is
 * that factura, and a devolución is nothing to return.
 */
async function saleForReturn(
  ctx: QueryCtx,
  orgId: string,
  row: Doc<"sales">,
): Promise<FoundTickets> {
  if (row.returnedSaleId !== undefined) return { invoices: [], sales: [] };
  if (row.invoiceId === undefined) return { invoices: [], sales: [row] };
  const invoice = await ctx.db.get(row.invoiceId);
  return invoice && invoice.orgId === orgId && isFactura(invoice)
    ? { invoices: [invoice], sales: [] }
    : { invoices: [], sales: [] };
}

/**
 * The ticket the code at the foot of a printed ticket names (see
 * ticketLookupCode in src/lib/ticket-code.ts): the caller's ticket of that
 * kind emitted at that millisecond. Usually one; two registers emitting in
 * the same millisecond would both be listed.
 */
export const findTicketByCode = query({
  args: {
    kind: v.union(v.literal("invoice"), v.literal("sale")),
    createdAt: v.number(),
  },
  handler: async (ctx, args): Promise<FoundTickets> => {
    const orgId = await requireOrgId(ctx);
    if (args.kind === "invoice") {
      const rows = await ctx.db
        .query("invoices")
        .withIndex("by_org_createdAt", (q) =>
          q.eq("orgId", orgId).eq("createdAt", args.createdAt),
        )
        .take(FOUND_LIMIT);
      return { invoices: rows.filter(isFactura), sales: [] };
    }
    const rows = await ctx.db
      .query("sales")
      .withIndex("by_org_createdAt", (q) =>
        q.eq("orgId", orgId).eq("createdAt", args.createdAt),
      )
      .take(FOUND_LIMIT);
    const found = await Promise.all(
      rows.map((row) => saleForReturn(ctx, orgId, row)),
    );
    return {
      invoices: found.flatMap((tickets) => tickets.invoices),
      sales: found.flatMap((tickets) => tickets.sales),
    };
  },
});

/**
 * The caller's facturas with this number, of any class, newest first; with
 * `pointOfSale`, only that point of sale's. The number is what the
 * customer reads off a factura printed before tickets carried their code.
 */
export const findInvoicesByNumber = query({
  args: { voucherNumber: v.number(), pointOfSale: v.optional(v.number()) },
  handler: async (ctx, args): Promise<FoundTickets> => {
    const orgId = await requireOrgId(ctx);
    const rows = await Promise.all(
      FACTURA_TYPES.map((voucherType) =>
        ctx.db
          .query("invoices")
          .withIndex("by_org_voucher", (q) =>
            q
              .eq("orgId", orgId)
              .eq("voucherType", voucherType)
              .eq("voucherNumber", args.voucherNumber),
          )
          .take(FOUND_LIMIT),
      ),
    );
    return {
      invoices: rows
        .flat()
        .filter(
          (row) =>
            isFactura(row) &&
            (args.pointOfSale === undefined || row.pointOfSale === args.pointOfSale),
        )
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, FOUND_LIMIT),
      sales: [],
    };
  },
});

/**
 * The caller's latest tickets that sold the product `key` (see
 * productSalesKey) and still have some of it to give back, newest first,
 * between `fromDay` and `toDay` (register days at `utcOffsetMinutes`).
 *
 * The days come from the product's daily rollup, so only the days it sold
 * are read, each up to the history page's daily limit: a product sold
 * once a month costs a day's tickets, not the month's. It stops after FOUND_LIMIT tickets or the
 * read budget, at a day boundary, and `continueFrom` is then the next
 * (older) day to search, passed back as `toDay`.
 */
export const findTicketsWithProduct = query({
  args: {
    key: v.string(),
    fromDay: v.string(),
    toDay: v.string(),
    utcOffsetMinutes: v.number(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<FoundTickets & { continueFrom?: string }> => {
    const orgId = await requireOrgId(ctx);
    assertValidUtcOffset(args.utcOffsetMinutes);
    if (!isIsoDate(args.fromDay) || !isIsoDate(args.toDay)) {
      throw new Error("El rango de días no es válido.");
    }
    const periods = await ctx.db
      .query("productSales")
      .withIndex("by_org_key_period", (q) =>
        q
          .eq("orgId", orgId)
          .eq("key", args.key)
          .gte("period", args.fromDay)
          .lte("period", args.toDay),
      )
      .order("desc")
      .collect();
    // Month rows ("2026-10") sort among the days; only the days are wanted.
    const days = periods.map((row) => row.period).filter(isIsoDate);

    const found: FoundTickets = { invoices: [], sales: [] };
    const seen = new Set<string>();
    let read = 0;
    for (const day of days) {
      if (
        found.invoices.length + found.sales.length >= FOUND_LIMIT ||
        read >= PRODUCT_SEARCH_READ_BUDGET
      ) {
        return { ...found, continueFrom: day };
      }
      const { from, to } = dayRangeAtOffset(day, args.utcOffsetMinutes);
      const [invoices, sales] = await Promise.all([
        ctx.db
          .query("invoices")
          .withIndex("by_org_createdAt", (q) =>
            q.eq("orgId", orgId).gte("createdAt", from).lt("createdAt", to),
          )
          .order("desc")
          .take(HISTORY_DAY_LIMIT),
        ctx.db
          .query("sales")
          .withIndex("by_org_createdAt", (q) =>
            q.eq("orgId", orgId).gte("createdAt", from).lt("createdAt", to),
          )
          .order("desc")
          .take(HISTORY_DAY_LIMIT),
      ]);
      read += invoices.length + sales.length;
      const sold = (items: Doc<"sales">["items"]) =>
        items.some((item) => productSalesKey(item) === args.key);
      const candidates: FoundTickets = {
        invoices: invoices.filter((row) => isFactura(row) && sold(row.items ?? [])),
        sales: [],
      };
      for (const row of sales) {
        if (!sold(row.items)) continue;
        const tickets = await saleForReturn(ctx, orgId, row);
        candidates.invoices.push(...tickets.invoices);
        candidates.sales.push(...tickets.sales);
      }
      for (const row of candidates.invoices) {
        if (seen.has(row._id)) continue;
        seen.add(row._id);
        const returns = await creditNotesOf(ctx, orgId, row._id);
        const items = row.items ?? [];
        const returned = returnedQuantities(
          items.length,
          returns.map((nc) => ({ items: nc.items ?? [] })),
        );
        if (leftOfProduct(items, returned, args.key) > 0) found.invoices.push(row);
      }
      for (const row of candidates.sales) {
        if (seen.has(row._id)) continue;
        seen.add(row._id);
        const returned = returnedQuantities(
          row.items.length,
          await returnsOf(ctx, orgId, row._id),
        );
        if (leftOfProduct(row.items, returned, args.key) > 0) found.sales.push(row);
      }
    }
    return found;
  },
});

/** The units of the product `key` a ticket's lines still have to give back. */
function leftOfProduct(
  items: Doc<"sales">["items"],
  returned: readonly number[],
  key: string,
): number {
  return items.reduce(
    (left, item, index) =>
      productSalesKey(item) === key
        ? left + item.quantity - (returned[index] ?? 0)
        : left,
    0,
  );
}
