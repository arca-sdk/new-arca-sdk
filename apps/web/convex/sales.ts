import { v } from "convex/values";
import { resolveUtcOffset, rollUpSale } from "./analytics";
import { requireUserId } from "./auth";
import { HISTORY_DAY_LIMIT } from "./invoices";
import { mutation, query } from "./_generated/server";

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
    /** The browser's timezone offset (see invoices.recordInvoice). */
    utcOffsetMinutes: v.optional(v.number()),
  },
  handler: async (ctx, { utcOffsetMinutes, ...args }) => {
    const userId = await requireUserId(ctx);
    const offset = resolveUtcOffset(utcOffsetMinutes);
    const existing = await ctx.db
      .query("sales")
      .withIndex("by_user_operation", (q) =>
        q.eq("userId", userId).eq("operationId", args.operationId),
      )
      .first();
    if (existing) return existing;

    if (!Number.isInteger(args.totalCents) || args.totalCents <= 0) {
      throw new Error("El total debe ser un entero positivo en centavos.");
    }
    const saleId = await ctx.db.insert("sales", {
      userId,
      ...args,
      rolledUpAt: Date.now(),
    });
    await rollUpSale(ctx, userId, args, offset);
    return (await ctx.db.get(saleId))!;
  },
});

/** The calling user's latest 20 non-invoiced sales, newest first. */
export const listSales = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("sales")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(20);
  },
});

/**
 * The calling user's non-invoiced sales with `from <= createdAt < to`,
 * newest first; the sales half of the history page (see
 * `listInvoicesBetween`).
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
      .take(HISTORY_DAY_LIMIT + 1);
  },
});
