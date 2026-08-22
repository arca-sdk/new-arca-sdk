import { v } from "convex/values";
import { requireUserId } from "./auth";
import { consumeStock } from "./invoices";
import { mutation, query } from "./_generated/server";
import { invoiceItemValidator } from "./schema";

/** Persists a sale that was not invoiced through ARCA and consumes its stock. */
export const recordSale = mutation({
  args: {
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    globalDiscountPercent: v.optional(v.number()),
    items: v.array(invoiceItemValidator),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const saleId = await ctx.db.insert("sales", { userId, ...args });
    await consumeStock(ctx, userId, args.items, { saleId });
    return saleId;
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
