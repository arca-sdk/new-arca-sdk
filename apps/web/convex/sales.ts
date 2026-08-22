import { v } from "convex/values";
import { requireUserId } from "./auth";
import { mutation, query } from "./_generated/server";

/** Persists a sale that was not invoiced through ARCA. */
export const recordSale = mutation({
  args: {
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await ctx.db.insert("sales", { userId, ...args });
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
