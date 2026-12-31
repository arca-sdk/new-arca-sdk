import { ConvexError, v } from "convex/values";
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
import {
  creditNotesOf,
  HISTORY_DAY_LIMIT,
  restoreStock,
  withUnitCosts,
} from "./invoices";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { invoiceItemValidator, paymentMethodValidator } from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { Infer } from "convex/values";
import { refundInFlight } from "../src/lib/store";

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
export async function returnableInvoice(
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
export async function returnableSale(ctx: QueryCtx, orgId: string, id: Id<"sales">) {
  const row = await ctx.db.get(id);
  if (
    !row ||
    row.orgId !== orgId ||
    row.returnedSaleId !== undefined ||
    row.returnWithoutTicket === true ||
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

type ReturnableSale = NonNullable<Awaited<ReturnType<typeof returnableSale>>>;

/**
 * Records a devolución of some lines of a non-invoiced sale (see
 * returnableSale): the row, priced like the dialog prices it, the units
 * back to stock when `restock`, and the rollups reduced. The register's
 * returns and the online store's refunds both go through here.
 */
export async function insertSaleReturn(
  ctx: MutationCtx,
  ticket: ReturnableSale,
  args: {
    lines: { line: number; quantity: number }[];
    restock: boolean;
    paymentMethod?: Infer<typeof paymentMethodValidator>;
    createdAt: number;
    utcOffsetMinutes: number;
    operationId: string;
    createdBy?: string;
  },
): Promise<Id<"sales">> {
  const orgId = ticket.row.orgId;
  const priced = priceReturn(ticket.items, ticket.returned, args.lines);
  const items = returnedItems(ticket.items, priced.lines);

  const returnId = await ctx.db.insert("sales", {
    orgId,
    createdBy: args.createdBy,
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
    // Goods that did not go back on the shelf keep their cost spent.
    { countTicket: false, goodsLost: !args.restock },
  );
  return returnId;
}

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
    const order = ticket.row.storeOrderId
      ? await ctx.db.get(ticket.row.storeOrderId)
      : null;
    if (
      order?.paidCheckoutId === order?.refundRequest?.paymentId &&
      refundInFlight(order?.refundRequest, Date.now())
    ) {
      // The refund gives the whole payment back: a devolución recorded now
      // would pay these units back a second time.
      throw new ConvexError(
        "Se está devolviendo el pago de este pedido online desde la Tienda. Esperá un momento y fijate cómo quedó.",
      );
    }
    const returnId = await insertSaleReturn(ctx, ticket, {
      lines: args.lines,
      restock: args.restock,
      paymentMethod: args.paymentMethod,
      createdAt: args.createdAt,
      utcOffsetMinutes: args.utcOffsetMinutes,
      operationId: args.operationId,
      createdBy: userId,
    });
    return (await ctx.db.get(returnId))!;
  },
});

/**
 * The nota de crédito claimed under `operationId`, if any: "pending" while
 * ARCA may hold it (its answer was lost, or it is on its way), "recorded"
 * with the approved NC, "none" when nothing was claimed or ARCA rejected it.
 */
async function creditNoteOfOperation(
  ctx: QueryCtx,
  orgId: string,
  operationId: string,
): Promise<
  | { state: "none" }
  | { state: "pending" }
  | { state: "recorded"; invoice: Doc<"invoices"> }
> {
  const claim = await ctx.db
    .query("invoiceOperations")
    .withIndex("by_org_operation", (q) =>
      q.eq("orgId", orgId).eq("operationId", operationId),
    )
    .first();
  if (!claim) return { state: "none" };
  if (claim.status !== "recorded") return { state: "pending" };
  const invoice = claim.invoiceId && (await ctx.db.get(claim.invoiceId));
  return invoice && invoice.status === "approved"
    ? { state: "recorded", invoice }
    : { state: "none" };
}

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
    return (await creditNoteOfOperation(ctx, orgId, args.operationId)).state;
  },
});

/**
 * The nota de crédito claimed under `operationId` (see
 * creditNoteOfOperation), for a return without its sale asked to go out as
 * a devolución under a key that already went out as a nota de crédito: the
 * same key is the same return, so it replays (or waits for) that NC.
 */
export const creditNoteByOperation = query({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await creditNoteOfOperation(ctx, orgId, args.operationId);
  },
});

/**
 * Records a devolución without its sale: an admin's, for goods whose sale
 * nobody could find, at the price agreed (today's or less, which
 * createUnlinkedReturn checks against the catalog before calling this).
 * Like recordSaleReturn, it restores the stock when the goods are fit for
 * sale and takes the amount out of the rollups, in one transaction, and is
 * idempotent on `operationId`.
 */
export const recordUnlinkedSaleReturn = mutation({
  args: {
    createdAt: v.number(),
    items: v.array(invoiceItemValidator),
    /** Whether the returned units go back to stock. */
    restock: v.boolean(),
    /** How the money went back to the customer. */
    paymentMethod: v.optional(paymentMethodValidator),
    operationId: v.string(),
    utcOffsetMinutes: v.number(),
  },
  handler: async (ctx, args) => {
    const { orgId, userId, role } = await requireOrg(ctx);
    if (role !== "admin") {
      throw new Error("Solo un administrador puede devolver sin comprobante.");
    }
    assertValidUtcOffset(args.utcOffsetMinutes);
    const existing = await ctx.db
      .query("sales")
      .withIndex("by_org_operation", (q) =>
        q.eq("orgId", orgId).eq("operationId", args.operationId),
      )
      .first();
    if (existing) return existing;
    // The same key already went out as a nota de crédito: one return, not
    // two (createUnlinkedReturn replays that NC before getting here; this
    // closes the gap of two requests at once).
    if ((await creditNoteOfOperation(ctx, orgId, args.operationId)).state !== "none") {
      throw new Error(
        "Esta devolución ya se mandó como nota de crédito: reintentala igual, no como devolución sin factura.",
      );
    }

    if (
      args.items.length === 0 ||
      args.items.some(
        (item) =>
          !Number.isInteger(item.quantity) ||
          item.quantity <= 0 ||
          !Number.isInteger(item.unitPriceCents) ||
          item.unitPriceCents <= 0 ||
          item.totalCents !== item.unitPriceCents * item.quantity,
      )
    ) {
      throw new Error("La devolución tiene líneas sin cantidad o importe válidos.");
    }
    const totalCents = args.items.reduce(
      (sum, item) => sum + item.unitPriceCents * item.quantity,
      0,
    );
    // No sale to take the cost from: the units are worth today's.
    const { items } = await withUnitCosts(ctx, orgId, args.items);
    const returnId = await ctx.db.insert("sales", {
      orgId,
      createdBy: userId,
      createdAt: args.createdAt,
      totalCents,
      paymentMethod: args.paymentMethod,
      items,
      returnWithoutTicket: true,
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
        totalCents,
        invoiced: false,
        paymentMethod: args.paymentMethod,
      },
      -1,
      { countTicket: false, goodsLost: !args.restock },
    );
    return (await ctx.db.get(returnId))!;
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
  if (row.returnedSaleId !== undefined || row.returnWithoutTicket === true) {
    return { invoices: [], sales: [] };
  }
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
    const { pointOfSale } = args;
    // Approved ones only, before the limit: every rejected attempt at a
    // number is a row too, and enough of them would leave the factura that
    // finally got it outside the rows read.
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
          // Newest first, so with more points of sale on one number than
          // the limit, the ones left out are the oldest.
          .order("desc")
          .filter((q) =>
            pointOfSale === undefined
              ? q.eq(q.field("status"), "approved")
              : q.and(
                  q.eq(q.field("status"), "approved"),
                  q.eq(q.field("pointOfSale"), pointOfSale),
                ),
          )
          .take(FOUND_LIMIT),
      ),
    );
    return {
      invoices: rows
        .flat()
        .filter(isFactura)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, FOUND_LIMIT),
      sales: [],
    };
  },
});

/**
 * Where a product search goes on from: a day, and on it only the tickets
 * emitted before `before` (ms); without it, the whole day.
 */
const searchCursorValidator = v.object({
  day: v.string(),
  before: v.optional(v.number()),
});

/**
 * The caller's latest tickets that sold the product `key` (see
 * productSalesKey) and still have some of it to give back, newest first,
 * from `start` (today for the first page) back to `fromDay` (register days
 * at `utcOffsetMinutes`).
 *
 * The days come from the product's daily rollup, so only the days it sold
 * are read: a product sold once a month costs a day's tickets, not the
 * month's. It stops at FOUND_LIMIT tickets (past it only for tickets
 * emitted in the same millisecond), at the read budget, or where a
 * day's tickets were cut at the history page's daily limit, and
 * `continueFrom` is then where the next page starts. A factura issued for
 * an earlier ticket is found on its own day, where the rollup counts it,
 * not through that ticket.
 */
export const findTicketsWithProduct = query({
  args: {
    key: v.string(),
    fromDay: v.string(),
    start: searchCursorValidator,
    utcOffsetMinutes: v.number(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<FoundTickets & { continueFrom?: { day: string; before?: number } }> => {
    const orgId = await requireOrgId(ctx);
    assertValidUtcOffset(args.utcOffsetMinutes);
    if (!isIsoDate(args.fromDay) || !isIsoDate(args.start.day)) {
      throw new Error("El rango de días no es válido.");
    }
    const periods = await ctx.db
      .query("productSales")
      .withIndex("by_org_key_period", (q) =>
        q
          .eq("orgId", orgId)
          .eq("key", args.key)
          .gte("period", args.fromDay)
          .lte("period", args.start.day),
      )
      .order("desc")
      .collect();
    // Month rows ("2026-10") sort among the days; only the days are wanted.
    const days = periods.map((row) => row.period).filter(isIsoDate);
    const sold = (items: Doc<"sales">["items"]) =>
      items.some((item) => productSalesKey(item) === args.key);

    const found: FoundTickets = { invoices: [], sales: [] };
    let count = 0;
    let read = 0;
    for (const day of days) {
      if (count >= FOUND_LIMIT || read >= PRODUCT_SEARCH_READ_BUDGET) {
        return { ...found, continueFrom: { day } };
      }
      const range = dayRangeAtOffset(day, args.utcOffsetMinutes);
      const upper =
        day === args.start.day && args.start.before !== undefined
          ? Math.min(args.start.before, range.to)
          : range.to;
      const [invoices, sales] = await Promise.all([
        ctx.db
          .query("invoices")
          .withIndex("by_org_createdAt", (q) =>
            q.eq("orgId", orgId).gte("createdAt", range.from).lt("createdAt", upper),
          )
          .order("desc")
          .take(HISTORY_DAY_LIMIT),
        ctx.db
          .query("sales")
          .withIndex("by_org_createdAt", (q) =>
            q.eq("orgId", orgId).gte("createdAt", range.from).lt("createdAt", upper),
          )
          .order("desc")
          .take(HISTORY_DAY_LIMIT),
      ]);
      read += invoices.length + sales.length;
      // A table cut at the limit was read down to its oldest row only. The
      // tickets from that millisecond back are the next page's: others
      // emitted in it (two registers) may not have been read.
      const cutAt = Math.max(
        invoices.length === HISTORY_DAY_LIMIT ? invoices.at(-1)!.createdAt : -Infinity,
        sales.length === HISTORY_DAY_LIMIT ? sales.at(-1)!.createdAt : -Infinity,
      );
      const candidates = [
        ...invoices
          .filter((row) => isFactura(row) && sold(row.items ?? []))
          .map((row) => ({ at: row.createdAt, invoice: row, sale: undefined })),
        ...sales
          .filter((row) => isOpenSale(row) && sold(row.items))
          .map((row) => ({ at: row.createdAt, invoice: undefined, sale: row })),
      ]
        .filter((candidate) => candidate.at > cutAt)
        .sort((a, b) => b.at - a.at);
      let previousAt: number | undefined;
      for (const candidate of candidates) {
        // This one is the next page's first. Never one emitted in the same
        // millisecond as the last one listed: the next page starts by time
        // alone, and would list that one again.
        if (count >= FOUND_LIMIT && candidate.at !== previousAt) {
          return { ...found, continueFrom: { day, before: candidate.at + 1 } };
        }
        previousAt = candidate.at;
        if (candidate.invoice) {
          const row = candidate.invoice;
          const items = row.items ?? [];
          const returns = await creditNotesOf(ctx, orgId, row._id);
          const returned = returnedQuantities(
            items.length,
            returns.map((nc) => ({ items: nc.items ?? [] })),
          );
          if (leftOfProduct(items, returned, args.key) > 0) {
            found.invoices.push(row);
            count += 1;
          }
        } else if (candidate.sale) {
          const row = candidate.sale;
          const returned = returnedQuantities(
            row.items.length,
            await returnsOf(ctx, orgId, row._id),
          );
          if (leftOfProduct(row.items, returned, args.key) > 0) {
            found.sales.push(row);
            count += 1;
          }
        }
      }
      if (cutAt > -Infinity) {
        // From the cut's millisecond again, whole. Unless the rows read
        // were all of that one (a page that would never move on): then
        // from before it.
        return {
          ...found,
          continueFrom: { day, before: cutAt + 1 < upper ? cutAt + 1 : cutAt },
        };
      }
    }
    return found;
  },
});

/**
 * A ticket without invoice that is still a sale of its own: not a
 * devolución (of a sale or of none), and not one that got its factura
 * afterwards (that factura is the ticket now).
 */
function isOpenSale(row: Doc<"sales">) {
  return (
    row.returnedSaleId === undefined &&
    row.returnWithoutTicket !== true &&
    row.invoiceId === undefined
  );
}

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
