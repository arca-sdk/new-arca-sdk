import { v } from "convex/values";
import * as Effect from "effect/Effect";
import { InvalidStockDeltaError, ProductNotFoundError } from "../src/lib/errors";
import { runOrgEffect } from "./effect";
import { requireOrgId } from "./auth";
import { mutation, query } from "./_generated/server";

/**
 * Adds (or, with a negative delta, removes) units of stock — the everyday
 * "received a box of N" operation. The new total is computed server-side from
 * the current row, so a concurrent sale can never be overwritten by a stale
 * count read in the browser. Receiving into an untracked product starts
 * tracking it from zero.
 */
export const receiveStock = mutation({
  args: { productId: v.id("products"), delta: v.number() },
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const product = yield* Effect.promise(() => ctx.db.get(args.productId));
      if (!product || product.orgId !== orgId || product.deletedAt !== undefined) {
        return yield* new ProductNotFoundError({});
      }
      if (!Number.isInteger(args.delta) || args.delta === 0) {
        return yield* new InvalidStockDeltaError();
      }
      const stockQuantity = (product.stockQuantity ?? 0) + args.delta;
      yield* Effect.promise(() => ctx.db.patch(product._id, { stockQuantity }));
      yield* Effect.promise(() =>
        ctx.db.insert("stockMovements", {
          orgId,
          productId: product._id,
          delta: args.delta,
          reason: product.stockQuantity === undefined ? "initial" : "received",
        }),
      );
      return stockQuantity;
    }),
});

/** The product's latest stock movements, newest first. */
export const listStockMovements = query({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const product = await ctx.db.get(args.productId);
    if (!product || product.orgId !== orgId || product.deletedAt !== undefined) {
      return [];
    }
    return await ctx.db
      .query("stockMovements")
      .withIndex("by_product", (q) => q.eq("productId", args.productId))
      .order("desc")
      .take(10);
  },
});
