import { v } from "convex/values";
import { requireUserId } from "./auth";
import { mutation, query } from "./_generated/server";
import { environmentValidator } from "./schema";

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

/** Persists the outcome of a FECAESolicitar call for the calling user. */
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
    /** ImpNeto in pesos; only set for A/B (C has no IVA breakdown). */
    netAmount: v.optional(v.number()),
    /** ImpIVA in pesos; only set for A/B. */
    ivaAmount: v.optional(v.number()),
    /** DocTipo of the identified receptor; absent = 99 (sin identificar). */
    receptorDocTipo: v.optional(v.number()),
    /** DocNro of the identified receptor; absent = 0. */
    receptorDocNro: v.optional(v.number()),
    /** CondicionIVAReceptorId as sent to WSFE; absent = 5 (consumidor final). */
    receptorCondicionIVAId: v.optional(v.number()),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await ctx.db.insert("invoices", { userId, ...args });
  },
});

/** The calling user's latest 20 invoices, newest first. */
export const listInvoices = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("invoices")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(20);
  },
});
