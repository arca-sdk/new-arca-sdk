import {
  assertValidProductDiscount,
  isValidTag,
  PROMOTION_NAME_MAX_LENGTH,
  type Promotion,
  type PromotionTarget,
} from "@arca-sdk/core/invoice";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { requireUserId } from "./auth";
import { productForBarcode } from "./products";
import { productDiscountValidator, promotionTargetValidator } from "./schema";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

/** A promotion as the catalog page lists it: the product's name for a product target. */
export type PromotionRow = Promotion & { productName?: string };

/** The promotion targeting exactly this target, if any. */
export async function promotionForTarget(
  ctx: QueryCtx,
  userId: string,
  target: PromotionTarget,
) {
  return target.kind === "tag"
    ? await ctx.db
        .query("promotions")
        .withIndex("by_user_tag", (q) =>
          q.eq("userId", userId).eq("target.tag", target.tag),
        )
        .unique()
    : await ctx.db
        .query("promotions")
        .withIndex("by_user_barcode", (q) =>
          q.eq("userId", userId).eq("target.barcode", target.barcode),
        )
        .unique();
}

/**
 * The caller's promotions, by name, in the shape `applyPromotions` takes
 * plus the product's name for a product target. A catalog has a handful,
 * so the register and the catalog page subscribe to the whole list.
 */
export const listPromotions = query({
  args: {},
  handler: async (ctx): Promise<PromotionRow[]> => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("promotions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const promotions = await Promise.all(
      rows.map(async (row): Promise<PromotionRow> => {
        const product =
          row.target.kind === "product"
            ? await productForBarcode(ctx, userId, row.target.barcode)
            : null;
        return {
          id: row._id,
          name: row.name,
          target: row.target,
          discount: row.discount,
          ...(row.globalDiscountApplies === false
            ? { globalDiscountApplies: false }
            : {}),
          ...(product ? { productName: product.name } : {}),
        };
      }),
    );
    return promotions.sort((a, b) => a.name.localeCompare(b.name, "es"));
  },
});

/** Validates a target and returns it trimmed, throwing the user-facing reason. */
function normalizeTarget(target: PromotionTarget): PromotionTarget {
  if (target.kind === "tag") {
    const tag = target.tag.trim();
    if (!isValidTag(tag)) throw new Error("La promo necesita una etiqueta.");
    return { kind: "tag", tag };
  }
  const barcode = target.barcode.trim();
  if (barcode === "") {
    throw new Error("La promo necesita el código de barras del producto.");
  }
  return { kind: "product", barcode };
}

/**
 * Creates a promotion, or updates the one with `id`. A rule for a tag is
 * checked for shape only — a sale price or a pack is measured against each
 * product's list price when the register prices a line, and skipped where
 * it would not be a discount; a rule for one product is checked against
 * that product's price right here, as the old per-product discount was. A
 * target carries a single promotion, so the register never has to choose
 * between two.
 */
export const upsertPromotion = mutation({
  args: {
    id: v.optional(v.id("promotions")),
    name: v.string(),
    target: promotionTargetValidator,
    discount: productDiscountValidator,
    globalDiscountApplies: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const name = args.name.trim();
    if (name === "" || name.length > PROMOTION_NAME_MAX_LENGTH) {
      throw new Error(
        `El nombre de la promo debe tener entre 1 y ${PROMOTION_NAME_MAX_LENGTH} caracteres.`,
      );
    }
    const target = normalizeTarget(args.target);
    if (target.kind === "product") {
      const product = await productForBarcode(ctx, userId, target.barcode);
      if (!product) {
        throw new Error(`El código ${target.barcode} no está en el catálogo.`);
      }
      assertValidProductDiscount(args.discount, product.unitPriceCents);
    } else {
      assertValidProductDiscount(args.discount, Number.POSITIVE_INFINITY);
    }

    const taken = await promotionForTarget(ctx, userId, target);
    if (taken && taken._id !== args.id) {
      throw new Error(
        target.kind === "tag"
          ? `La etiqueta "${target.tag}" ya tiene la promo "${taken.name}".`
          : `El producto ${target.barcode} ya tiene la promo "${taken.name}".`,
      );
    }

    const fields = {
      name,
      target,
      discount: args.discount,
      // Undefined deletes on patch: the opt-out is only stored when false.
      globalDiscountApplies:
        args.globalDiscountApplies === false ? false : undefined,
    };
    if (args.id) {
      const row = await ctx.db.get(args.id);
      if (!row || row.userId !== userId) {
        throw new Error("Promo inexistente.");
      }
      await ctx.db.patch(args.id, fields);
      return args.id;
    }
    return await ctx.db.insert("promotions", { userId, ...fields });
  },
});

/** Deletes a promotion; the products keep their tags. */
export const removePromotion = mutation({
  args: { id: v.id("promotions") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get(args.id);
    if (!row || row.userId !== userId) return;
    await ctx.db.delete(args.id);
  },
});

/**
 * Moves a product's legacy own discount into a promotion targeting the
 * product, named after it, and clears the product's fields. A product that
 * already has a product-targeted promotion just loses the legacy copy (the
 * promotion was already winning). Shared by the migration below and the
 * demo seed.
 */
export async function convertProductDiscount(
  ctx: MutationCtx,
  product: {
    _id: Id<"products">;
    userId: string;
    barcode: string;
    name: string;
    discount?: Promotion["discount"];
    globalDiscountApplies?: boolean;
  },
): Promise<boolean> {
  if (!product.discount) return false;
  const target: PromotionTarget = { kind: "product", barcode: product.barcode };
  const taken = await promotionForTarget(ctx, product.userId, target);
  if (!taken) {
    await ctx.db.insert("promotions", {
      userId: product.userId,
      name: product.name,
      target,
      discount: product.discount,
      globalDiscountApplies:
        product.globalDiscountApplies === false ? false : undefined,
    });
  }
  await ctx.db.patch(product._id, {
    discount: undefined,
    globalDiscountApplies: undefined,
  });
  return true;
}

/**
 * One-off conversion of the discounts stored on products (the system
 * before promotions) into product-targeted promotions, one page of the
 * catalog per call so a 17k catalog stays under the per-mutation limits;
 * the browser loops on `continueCursor` until `isDone`. Idempotent: a
 * second run finds nothing to convert.
 */
export const migrateProductDiscounts = mutation({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const page = await ctx.db
      .query("products")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .paginate(args.paginationOpts);
    let converted = 0;
    for (const product of page.page) {
      // A removed product's discount is history: dropped, not promoted.
      if (product.deletedAt !== undefined) {
        if (product.discount !== undefined) {
          await ctx.db.patch(product._id, {
            discount: undefined,
            globalDiscountApplies: undefined,
          });
        }
        continue;
      }
      if (await convertProductDiscount(ctx, product)) converted++;
    }
    return {
      converted,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});
