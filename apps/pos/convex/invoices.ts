import { v, type Infer } from "convex/values";
import { requireUserId } from "./auth";
import { productForBarcode } from "./products";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { environmentValidator, invoiceItemValidator } from "./schema";
import type { Id } from "./_generated/dataModel";

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

/**
 * Subtracts every sold line from its tracked product and appends the matching
 * stockMovements rows. Must run in the same Convex transaction as the insert
 * of the invoice/sale it references, so the sale, the stock counter and the
 * movement ledger never diverge.
 *
 * Quantities are checked here rather than trusted: the mutations that call
 * this are public, and a zero or negative quantity would add stock.
 */
export async function consumeStock(
  ctx: MutationCtx,
  userId: string,
  items: Infer<typeof invoiceItemValidator>[],
  ref: { invoiceId: Id<"invoices"> } | { saleId: Id<"sales"> },
): Promise<void> {
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error(
        `La cantidad de ${item.name} debe ser un entero positivo.`,
      );
    }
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
        ...ref,
      });
    }
  }
}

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
    operationId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const invoiceId = await ctx.db.insert("invoices", { userId, ...args });

    // An approved invoice consumes stock from every tracked product it sold;
    // rejected attempts leave the catalog untouched.
    if (args.status === "approved" && args.items) {
      await consumeStock(ctx, userId, args.items, { invoiceId });
    }

    return invoiceId;
  },
});

/**
 * The approved invoice a previous attempt recorded under this operation id,
 * if any. createInvoice asks before calling WSFE, so a retry after a lost
 * response gets that factura back instead of authorizing a second one.
 */
export const approvedByOperation = query({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("invoices")
      .withIndex("by_user_operation", (q) =>
        q.eq("userId", userId).eq("operationId", args.operationId),
      )
      .filter((q) => q.eq(q.field("status"), "approved"))
      .first();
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
