import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { environmentValidator } from "./schema";

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

/** Persists the outcome of a FECAESolicitar call. */
export const recordInvoice = mutation({
  args: {
    createdAt: v.number(),
    environment: environmentValidator,
    cuit: v.number(),
    pointOfSale: v.number(),
    voucherType: v.number(),
    voucherNumber: v.number(),
    amount: v.number(),
    currency: v.string(),
    status: v.union(v.literal("approved"), v.literal("rejected")),
    cae: v.optional(v.string()),
    caeExpiration: v.optional(v.string()),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("invoices", args);
  },
});

/** Latest 20 invoices, newest first. */
export const listInvoices = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db
      .query("invoices")
      .withIndex("by_createdAt")
      .order("desc")
      .take(20);
  },
});
