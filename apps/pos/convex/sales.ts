import { v } from "convex/values";
import { isValidDiscountPercent } from "@arca-sdk/core/invoice";
import { applyRollups, assertValidUtcOffset } from "./analytics";
import { requireUserId } from "./auth";
import { consumeStock, HISTORY_DAY_LIMIT, RECENT_LIMIT } from "./invoices";
import { mutation, query } from "./_generated/server";
import { invoiceItemValidator, paymentMethodValidator } from "./schema";

/**
 * Persists a sale that was not invoiced through ARCA and consumes its stock.
 * Idempotent on `operationId`: a replay returns the sale already recorded
 * for that key without touching stock again. Convex indexes are not unique
 * constraints, so the check lives here, inside the transaction.
 *
 * The amounts are re-checked even though the TanStack server function
 * already validated them: this mutation is public, so a client holding the
 * user's token can call it directly.
 */
export const recordSale = mutation({
  args: {
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    globalDiscountPercent: v.optional(v.number()),
    paymentMethod: v.optional(paymentMethodValidator),
    items: v.array(invoiceItemValidator),
    operationId: v.string(),
    /** The register's timezone offset, which decides the rollup day (see localUtcOffsetMinutes). */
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

    if (!Number.isInteger(args.totalCents) || args.totalCents <= 0) {
      throw new Error("El total debe ser un entero positivo en centavos.");
    }
    if (
      args.globalDiscountPercent !== undefined &&
      !isValidDiscountPercent(args.globalDiscountPercent)
    ) {
      throw new Error("El descuento global debe ser un entero entre 1 y 99.");
    }
    if (args.items.length === 0) {
      throw new Error("La venta no tiene productos.");
    }

    const { utcOffsetMinutes, ...row } = args;
    const saleId = await ctx.db.insert("sales", {
      userId,
      ...row,
      rolledUpAt: Date.now(),
    });
    await consumeStock(ctx, userId, args.items, { saleId }, args.createdAt);
    await applyRollups(ctx, userId, {
      createdAt: args.createdAt,
      utcOffsetMinutes,
      items: args.items,
      totalCents: args.totalCents,
      invoiced: false,
      paymentMethod: args.paymentMethod,
    });
    return (await ctx.db.get(saleId))!;
  },
});

/**
 * The calling user's latest RECENT_LIMIT non-invoiced sales, newest first;
 * the sales half of the register's dialog (see `listRecentInvoices`).
 */
export const listRecentSales = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("sales")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(RECENT_LIMIT);
  },
});

/**
 * The calling user's non-invoiced sales with `from <= createdAt < to`,
 * newest first; the sales half of the history page (see `listInvoices`).
 */
export const listSales = query({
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
