import { v } from "convex/values";
import { requireUserId } from "./auth";
import { productForBarcode } from "./products";
import { mutation, query } from "./_generated/server";
import { environmentValidator, invoiceItemValidator } from "./schema";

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
    netAmount: v.optional(v.number()),
    ivaAmount: v.optional(v.number()),
    receptorDocTipo: v.optional(v.number()),
    receptorDocNro: v.optional(v.number()),
    receptorCondicionIVAId: v.optional(v.number()),
    globalDiscountPercent: v.optional(v.number()),
    items: v.optional(v.array(invoiceItemValidator)),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const invoiceId = await ctx.db.insert("invoices", { userId, ...args });

    // An approved invoice consumes stock from every tracked product it sold;
    // rejected attempts leave the catalog untouched. Runs in the same Convex
    // transaction as the insert, so the invoice, the stock counter and the
    // movement ledger never diverge.
    if (args.status === "approved" && args.items) {
      for (const item of args.items) {
        const product = await productForBarcode(ctx, userId, item.barcode);
        if (product && product.stockQuantity !== undefined) {
          await ctx.db.patch(product._id, {
            stockQuantity: product.stockQuantity - item.quantity,
          });
          await ctx.db.insert("stockMovements", {
            userId,
            productId: product._id,
            delta: -item.quantity,
            reason: "sale",
            invoiceId,
          });
        }
      }
    }

    return invoiceId;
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
