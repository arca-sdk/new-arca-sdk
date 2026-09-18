import { v } from "convex/values";
import {
  invoiceClassOfVoucherType,
  isCreditNoteType,
  priceReturn,
  returnedQuantities,
} from "@arca-sdk/core/invoice";
import { applyRollups, assertValidUtcOffset } from "./analytics";
import { requireUserId } from "./auth";
import { restoreStock } from "./invoices";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { paymentMethodValidator } from "./schema";
import { returnedItems } from "../src/lib/returns";
import type { Id } from "./_generated/dataModel";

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

/** Every approved nota de crédito issued against one invoice. */
async function creditNotesOf(ctx: QueryCtx, userId: string, id: Id<"invoices">) {
  return await ctx.db
    .query("invoices")
    .withIndex("by_user_annuls", (q) => q.eq("userId", userId).eq("annulsId", id))
    // Rejected NC attempts gave nothing back and must not block a retry.
    .filter((q) => q.eq(q.field("status"), "approved"))
    .collect();
}

/** Every devolución recorded against one sale. */
async function returnsOf(ctx: QueryCtx, userId: string, id: Id<"sales">) {
  return await ctx.db
    .query("sales")
    .withIndex("by_user_returned", (q) =>
      q.eq("userId", userId).eq("returnedSaleId", id),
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
  userId: string,
  id: Id<"invoices">,
) {
  const row = await ctx.db.get(id);
  if (
    !row ||
    row.userId !== userId ||
    row.status !== "approved" ||
    isCreditNoteType(row.voucherType) ||
    !invoiceClassOfVoucherType(row.voucherType) ||
    !row.items ||
    row.items.length === 0
  ) {
    return null;
  }
  const returns = await creditNotesOf(ctx, userId, row._id);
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
 * caller's, is itself a devolución or has no lines.
 */
async function returnableSale(ctx: QueryCtx, userId: string, id: Id<"sales">) {
  const row = await ctx.db.get(id);
  if (
    !row ||
    row.userId !== userId ||
    row.returnedSaleId !== undefined ||
    row.items.length === 0
  ) {
    return null;
  }
  const returns = await returnsOf(ctx, userId, row._id);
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
    const userId = await requireUserId(ctx);
    if (args.ref.kind === "sale") {
      const ticket = await returnableSale(ctx, userId, args.ref.id);
      if (!ticket) return null;
      return {
        createdAt: ticket.row.createdAt,
        paymentMethod: ticket.row.paymentMethod,
        items: withReturned(ticket.items, ticket.returned),
      };
    }
    const ticket = await returnableInvoice(ctx, userId, args.ref.id);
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
    const userId = await requireUserId(ctx);
    assertValidUtcOffset(args.utcOffsetMinutes);
    const existing = await ctx.db
      .query("sales")
      .withIndex("by_user_operation", (q) =>
        q.eq("userId", userId).eq("operationId", args.operationId),
      )
      .first();
    if (existing) return existing;

    const ticket = await returnableSale(ctx, userId, args.saleId);
    if (!ticket) throw new Error("No se encontró el ticket a devolver.");
    const priced = priceReturn(ticket.items, ticket.returned, args.lines);
    const items = returnedItems(ticket.items, priced.lines);

    const returnId = await ctx.db.insert("sales", {
      userId,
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
      await restoreStock(ctx, userId, items, { saleId: returnId });
    }
    await applyRollups(
      ctx,
      userId,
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
