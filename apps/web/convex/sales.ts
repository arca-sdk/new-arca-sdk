import { ConvexError, v } from "convex/values";
import { resolveUtcOffset, rollUpSale } from "./analytics";
import { requireUserId } from "./auth";
import { HISTORY_DAY_LIMIT, invoiceableSale } from "./invoices";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { pendingInvoiceValidator } from "./schema";
import type { Doc } from "./_generated/dataModel";

type PendingInvoice = NonNullable<Doc<"sales">["pendingInvoice"]>;

/** Whether two pending facturas are the same request: claim, class and receiver. */
function samePendingInvoice(a: PendingInvoice, b: PendingInvoice): boolean {
  return (
    a.operationId === b.operationId &&
    a.invoiceClass === b.invoiceClass &&
    a.receptorCuit === b.receptorCuit &&
    a.receptorCondicionIVAId === b.receptorCondicionIVAId &&
    a.receptorDoc === b.receptorDoc
  );
}

/** The sale recorded under one idempotency key, if any. */
function saleByOperationId(ctx: QueryCtx, userId: string, operationId: string) {
  return ctx.db
    .query("sales")
    .withIndex("by_user_operation", (q) =>
      q.eq("userId", userId).eq("operationId", operationId),
    )
    .first();
}

/**
 * Persists a sale that was not invoiced through ARCA. Idempotent on
 * `operationId`: a replay returns the sale already recorded for that key
 * instead of inserting a second one. Convex indexes are not unique
 * constraints, so the check lives here, inside the transaction.
 *
 * The amount is re-checked even though the TanStack server function already
 * validated it: this mutation is public, so a client holding the user's
 * token can call it directly.
 */
export const recordSale = mutation({
  args: {
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    operationId: v.string(),
    /**
     * The factura whose emission ended without ARCA's answer (see the
     * schema). Its claim is this sale's own key: the factura's operation.
     */
    pendingInvoice: v.optional(pendingInvoiceValidator),
    /** The browser's timezone offset (see invoices.recordInvoice). */
    utcOffsetMinutes: v.optional(v.number()),
  },
  handler: async (ctx, { utcOffsetMinutes, ...args }) => {
    const userId = await requireUserId(ctx);
    const offset = resolveUtcOffset(utcOffsetMinutes);
    const existing = await saleByOperationId(ctx, userId, args.operationId);
    if (existing) return existing;

    if (!Number.isInteger(args.totalCents) || args.totalCents <= 0) {
      throw new Error("El total debe ser un entero positivo en centavos.");
    }
    if (args.pendingInvoice) {
      if (args.pendingInvoice.operationId !== args.operationId) {
        throw new Error("La factura pendiente no es la de esta venta.");
      }
      // A request that stalled past its claim's takeover may only now
      // learn it got no answer, after the takeover recorded the factura:
      // the sale is that factura's, not a ticket waiting on it.
      const claim = await ctx.db
        .query("invoiceOperations")
        .withIndex("by_user_operation", (q) =>
          q.eq("userId", userId).eq("operationId", args.operationId),
        )
        .unique();
      if (claim?.status === "recorded") {
        throw new Error("La factura de esta venta ya quedó registrada.");
      }
    }
    const saleId = await ctx.db.insert("sales", {
      userId,
      ...args,
      rolledUpAt: Date.now(),
      rolledUpUtcOffsetMinutes: offset,
    });
    await rollUpSale(ctx, userId, args, offset);
    return (await ctx.db.get(saleId))!;
  },
});

/**
 * The sale recorded under one operation id, if any. createInvoice asks
 * before emitting: a factura left pending was saved as a sale under the
 * factura's key, and a replay must invoice that sale rather than record it
 * a second time.
 */
export const getSaleByOperation = query({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await saleByOperationId(ctx, userId, args.operationId);
  },
});

/** A sale as the factura issued for it afterwards needs it; null when it already has one. */
export const getInvoiceable = query({
  args: { saleId: v.id("sales") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await invoiceableSale(ctx, userId, args.saleId);
  },
});

/**
 * Marks a sale as waiting on the factura about to be asked of ARCA, when the
 * sale was there first (the user is invoicing it from a list). It runs
 * before the request, so a ticket whose factura ARCA may hold always says
 * so, and the retry knows which request to repeat. The flag also says which
 * operation claim is invoicing the ticket: a pending one is never replaced
 * (that would forget the claim that knows which voucher to look up), and a
 * caller holding a different claim, or about to send a different class or
 * receiver than the flag names, is refused. The refusals are ConvexErrors
 * so their text reaches the user in production.
 */
export const markPendingInvoice = mutation({
  args: { saleId: v.id("sales"), pendingInvoice: pendingInvoiceValidator },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const sale = await invoiceableSale(ctx, userId, args.saleId);
    if (!sale) throw new Error("Ese ticket ya tiene su factura.");
    const pending = sale.pendingInvoice;
    if (!pending) {
      await ctx.db.patch(sale._id, { pendingInvoice: args.pendingInvoice });
    } else if (!samePendingInvoice(pending, args.pendingInvoice)) {
      // Another request flagged this ticket after this one read it. Under
      // another claim, the two do not see each other; under the same one,
      // the retry would repeat the flag's class and receiver, not the ones
      // this request is about to send. Either way this one must stop here,
      // before ARCA is asked, or the ticket could end up with two facturas.
      throw new ConvexError(
        "Ya hay una factura en curso para este ticket. Esperá a que termine y volvé a intentar.",
      );
    }
  },
});

/**
 * Takes back a flag markPendingInvoice put on moments ago, when the emission
 * it announced failed without anything the ticket could be waiting on (a
 * validation, ARCA saying no before a voucher was requested). Only the
 * flag of that same operation, and never while its claim remembers a
 * requested voucher: then ARCA may hold the factura and the flag stays.
 */
export const clearPendingInvoice = mutation({
  args: { saleId: v.id("sales"), operationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const sale = await ctx.db.get(args.saleId);
    if (
      !sale ||
      sale.userId !== userId ||
      sale.pendingInvoice?.operationId !== args.operationId
    ) {
      return;
    }
    const claim = await ctx.db
      .query("invoiceOperations")
      .withIndex("by_user_operation", (q) =>
        q.eq("userId", userId).eq("operationId", args.operationId),
      )
      .unique();
    if (claim?.attempt) return;
    await ctx.db.patch(sale._id, { pendingInvoice: undefined });
  },
});

/**
 * The calling user's latest 20 non-invoiced sales, newest first. A sale
 * that got its factura afterwards is listed as that factura instead.
 */
export const listSales = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("sales")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .filter((q) => q.eq(q.field("invoiceId"), undefined))
      .take(20);
  },
});

/**
 * The calling user's non-invoiced sales with `from <= createdAt < to`,
 * newest first; the sales half of the history page (see
 * `listInvoicesBetween`). A sale that got its factura afterwards is listed
 * as that factura, on the factura's day.
 */
export const listSalesBetween = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("sales")
      .withIndex("by_user_createdAt", (q) =>
        q.eq("userId", userId).gte("createdAt", args.from).lt("createdAt", args.to),
      )
      .order("desc")
      .filter((q) => q.eq(q.field("invoiceId"), undefined))
      .take(HISTORY_DAY_LIMIT + 1);
  },
});
