import { v } from "convex/values";
import { requireCashier } from "./auth";
import { mutation, query } from "./_generated/server";
import { environmentValidator, invoiceItemValidator } from "./schema";

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

/**
 * Persists the outcome of a FECAESolicitar call for the calling restaurant.
 * Approved and rejected attempts are both recorded — the emission history has
 * to show what ARCA turned down, not only what it authorized.
 */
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
    netAmount: v.optional(v.number()),
    ivaAmount: v.optional(v.number()),
    receptorDocTipo: v.optional(v.number()),
    receptorDocNro: v.optional(v.number()),
    receptorCondicionIVAId: v.optional(v.number()),
    globalDiscountPercent: v.optional(v.number()),
    /** The order behind the invoice; its lines travel denormalized in `items`. */
    orderId: v.optional(v.id("orders")),
    items: v.optional(v.array(invoiceItemValidator)),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    if (args.orderId !== undefined) {
      const order = await ctx.db.get(args.orderId);
      if (!order || order.orgId !== orgId) {
        throw new Error("Comanda inexistente.");
      }
    }
    return await ctx.db.insert("invoices", { orgId, ...args });
  },
});

/**
 * The approved invoice already emitted for an order, if any. The settle flow
 * asks before calling WSFE: a retry after the close failed must reuse the CAE
 * that ARCA already granted for this comanda, not request a second one.
 */
export const approvedForOrder = query({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    return await ctx.db
      .query("invoices")
      .withIndex("by_org_order", (q) =>
        q.eq("orgId", orgId).eq("orderId", args.orderId),
      )
      .filter((q) => q.eq(q.field("status"), "approved"))
      .first();
  },
});

/** The restaurant's latest 20 invoices, newest first. Cashier-only. */
export const listInvoices = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireCashier(ctx);
    return await ctx.db
      .query("invoices")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      .take(20);
  },
});
