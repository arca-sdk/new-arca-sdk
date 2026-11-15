import {
  assertValidProductDiscount,
  isValidProductDiscount,
  PROMOTION_NAME_MAX_LENGTH,
  type ProductDiscount,
  type Promotion,
} from "@arca-sdk/core/invoice";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import * as Effect from "effect/Effect";
import { requireOrgId } from "./auth";
import {
  bumpCatalogVersion,
  catalogVersionOnce,
  productForBarcode,
} from "./products";
import { productDiscountValidator } from "./schema";
import { keptOnScaleLabel, sellsByScaleLabel } from "../src/lib/barcodes";
import {
  PromotionAboveListPriceError,
  PromotionNotFoundError,
  ScaleArticlePromotionError,
} from "../src/lib/errors";
import { COUNTED_PRODUCTS_LIMIT } from "../src/lib/promotions";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";

/** The caller's promotion with this id. */
export function requirePromotion(
  ctx: QueryCtx,
  orgId: string,
  id: Id<"promotions">,
): Effect.Effect<Doc<"promotions">, PromotionNotFoundError> {
  return Effect.gen(function* () {
    const row = yield* Effect.promise(() => ctx.db.get(id));
    if (!row || row.orgId !== orgId) {
      return yield* new PromotionNotFoundError();
    }
    return row;
  });
}

/**
 * Checks that a rule is a real discount for a product at its list price,
 * failing with the reason and the product's name. A percentage or an NxM
 * always is; a sale price or a pack must stay below list. An article
 * without a price takes a percentage only, the one kind its scale labels
 * keep (see keptOnScaleLabel). Run whenever a product joins a promotion,
 * is saved with one, or the rule of a promotion with members changes, so a
 * member never sells above list and the owner hears about the clash at the
 * moment it is made instead of at the till.
 */
export function checkDiscountFitsProduct(
  discount: ProductDiscount,
  product: { name: string; unitPriceCents: number },
): Effect.Effect<
  void,
  ScaleArticlePromotionError | PromotionAboveListPriceError
> {
  return Effect.gen(function* () {
    if (sellsByScaleLabel(product) && !keptOnScaleLabel(discount)) {
      return yield* new ScaleArticlePromotionError({
        productName: product.name,
      });
    }
    if (isValidProductDiscount(discount, product.unitPriceCents)) return;
    if (discount.kind === "price" || discount.kind === "pack") {
      return yield* new PromotionAboveListPriceError({
        productName: product.name,
        unitPriceCents: product.unitPriceCents,
        offer: discount,
      });
    }
    // A percentage or an NxM fits any price, so only a malformed rule gets
    // here: the validators keep those out, and this throws a defect.
    assertValidProductDiscount(discount, product.unitPriceCents);
  });
}

/** The promotion as `applyPromotions` and the pages take it. */
function toPromotion(row: Doc<"promotions">): Promotion {
  return {
    id: row._id,
    name: row.name,
    discount: row.discount,
    ...(row.globalDiscountApplies === false
      ? { globalDiscountApplies: false }
      : {}),
  };
}

async function promotionRows(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("promotions")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
}

/**
 * A business's promotions in the shape `applyPromotions` takes, for the
 * functions that price products without a signed-in caller (the online
 * store's).
 */
export async function promotionsForOrg(
  ctx: QueryCtx,
  orgId: string,
): Promise<Promotion[]> {
  return (await promotionRows(ctx, orgId)).map(toPromotion);
}

/**
 * The caller's promotions, by name, in the shape `applyPromotions` takes.
 * A catalog has a handful, so the register, the server and the back-office
 * pages subscribe to the whole list.
 */
export const listPromotions = query({
  args: {},
  handler: async (ctx): Promise<Promotion[]> => {
    const orgId = await requireOrgId(ctx);
    const rows = await promotionRows(ctx, orgId);
    return rows
      .map(toPromotion)
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
  },
});

/**
 * Members written per mutation: far below the per-mutation write limit, so
 * removing a promotion with thousands of products takes a few calls
 * instead of failing.
 */
const MEMBER_WRITE_BATCH = 1000;

/**
 * Most members a rule change checks in one mutation: a whole 17k catalog
 * stays under Convex's per-transaction read budget (32k documents, 16 MiB)
 * and no promotion comes near it. Past the bound the edit is refused with
 * the reason rather than let a member through unchecked.
 */
const MAX_VALIDATED_MEMBERS = 20_000;

/**
 * The members of a promotion still on sale, as a query to page or take: an
 * index range, so removed members cost nothing to skip.
 */
function memberQuery(
  ctx: QueryCtx,
  orgId: string,
  promotionId: Id<"promotions">,
) {
  return ctx.db.query("products").withIndex("by_org_promotion", (q) =>
    q.eq("orgId", orgId).eq("promotionId", promotionId).eq("deletedAt", undefined),
  );
}

/**
 * How many products on sale each promotion has, for the promotions page;
 * capped at COUNTED_PRODUCTS_LIMIT so a promotion covering the whole
 * catalog does not read it all on every change.
 */
export const promotionProductCounts = query({
  args: {},
  handler: async (ctx): Promise<{ id: string; count: number }[]> => {
    const orgId = await requireOrgId(ctx);
    const rows = await promotionRows(ctx, orgId);
    return await Promise.all(
      rows.map(async (row) => ({
        id: row._id,
        count: (
          await memberQuery(ctx, orgId, row._id).take(COUNTED_PRODUCTS_LIMIT + 1)
        ).length,
      })),
    );
  },
});

/** The products on sale that belong to a promotion, one page at a time. */
export const listPromotionProducts = query({
  args: { promotionId: v.id("promotions"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await memberQuery(ctx, orgId, args.promotionId).paginate(
      args.paginationOpts,
    );
  },
});

/**
 * Creates a promotion, or updates the one with `id`. The rule is checked
 * for shape and, on an update, against the list price of every member, so
 * a sale price or a pack raised above what a member sells for is refused
 * with the product's name instead of silently skipped at the register.
 * Every member is read for that (only a sale price or a pack needs it), up
 * to MAX_VALIDATED_MEMBERS.
 */
export const upsertPromotion = mutation({
  args: {
    id: v.optional(v.id("promotions")),
    name: v.string(),
    discount: productDiscountValidator,
    globalDiscountApplies: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const name = args.name.trim();
    if (name === "" || name.length > PROMOTION_NAME_MAX_LENGTH) {
      throw new Error(
        `El nombre de la promo debe tener entre 1 y ${PROMOTION_NAME_MAX_LENGTH} caracteres.`,
      );
    }
    assertValidProductDiscount(args.discount, Number.POSITIVE_INFINITY);

    const fields = {
      name,
      discount: args.discount,
      // Undefined deletes on patch: the opt-out is only stored when false.
      globalDiscountApplies:
        args.globalDiscountApplies === false ? false : undefined,
    };
    if (args.id) {
      await Effect.runPromise(requirePromotion(ctx, orgId, args.id));
      // A sale price or a pack depends on the list price, and an article
      // without one takes a percentage only: any rule but a percentage can
      // clash with a member.
      if (args.discount.kind !== "percent") {
        const members = await memberQuery(ctx, orgId, args.id).take(
          MAX_VALIDATED_MEMBERS + 1,
        );
        if (members.length > MAX_VALIDATED_MEMBERS) {
          throw new Error(
            `La promo tiene más de ${MAX_VALIDATED_MEMBERS} productos y la regla no se puede verificar contra todos; repartilos en varias promos.`,
          );
        }
        for (const member of members) {
          Effect.runSync(checkDiscountFitsProduct(args.discount, member));
        }
      }
      await ctx.db.patch(args.id, fields);
      return args.id;
    }
    return await ctx.db.insert("promotions", { orgId, ...fields });
  },
});

/**
 * Deletes a promotion and takes its products out of it, a batch of members
 * per call: the browser calls again until `done`. The row itself goes with
 * the last batch, so a product never points at a promotion that is gone
 * for longer than the removal takes (and if it did, it would sell at list
 * price: see `applyPromotions`).
 */
export const removePromotion = mutation({
  args: { id: v.id("promotions") },
  handler: async (ctx, args): Promise<{ done: boolean }> => {
    const orgId = await requireOrgId(ctx);
    const row = await ctx.db.get(args.id);
    if (!row || row.orgId !== orgId) return { done: true };
    // Removed products are cleared too, so a revived one starts clean.
    const members = await ctx.db
      .query("products")
      .withIndex("by_org_promotion", (q) =>
        q.eq("orgId", orgId).eq("promotionId", args.id),
      )
      .take(MEMBER_WRITE_BATCH + 1);
    if (members.length > 0) {
      const catalogVersion = await bumpCatalogVersion(ctx, orgId);
      for (const member of members.slice(0, MEMBER_WRITE_BATCH)) {
        await ctx.db.patch(member._id, { promotionId: undefined, catalogVersion });
      }
    }
    if (members.length > MEMBER_WRITE_BATCH) return { done: false };
    await ctx.db.delete(args.id);
    return { done: true };
  },
});

/**
 * Puts the product with this barcode into a promotion: the scan-in flow of
 * the promotions page. Answers, instead of throwing, when the product is
 * already in it or belongs to another promotion, so the page can say which
 * one and ask before moving it (`move`). Throws for a code that is not in
 * the catalog or a rule that is not a discount at the product's price.
 */
export const addProductToPromotion = mutation({
  args: {
    promotionId: v.id("promotions"),
    barcode: v.string(),
    move: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { status: "added" | "already"; product: { name: string; barcode: string } }
    | {
        status: "conflict";
        product: { name: string; barcode: string };
        currentPromotion: { id: Id<"promotions">; name: string };
      }
  > => {
    const orgId = await requireOrgId(ctx);
    const promotion = await Effect.runPromise(
      requirePromotion(ctx, orgId, args.promotionId),
    );
    const barcode = args.barcode.trim();
    const product = await productForBarcode(ctx, orgId, barcode);
    if (!product) {
      throw new Error(`El código ${barcode} no está en el catálogo.`);
    }
    const summary = { name: product.name, barcode: product.barcode };
    if (product.promotionId === promotion._id) {
      return { status: "already", product: summary };
    }
    if (product.promotionId !== undefined && !args.move) {
      const current = await ctx.db.get(product.promotionId);
      if (current && current.orgId === orgId) {
        return {
          status: "conflict",
          product: summary,
          currentPromotion: { id: current._id, name: current.name },
        };
      }
      // A dangling id (promotion deleted mid-removal) is no conflict.
    }
    Effect.runSync(checkDiscountFitsProduct(promotion.discount, product));
    const catalogVersion = await bumpCatalogVersion(ctx, orgId);
    await ctx.db.patch(product._id, {
      promotionId: promotion._id,
      catalogVersion,
    });
    return { status: "added", product: summary };
  },
});

/** Takes a product out of whatever promotion it is in. */
export const removeProductFromPromotion = mutation({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const product = await ctx.db.get(args.productId);
    if (!product || product.orgId !== orgId) {
      throw new Error("Producto inexistente.");
    }
    if (product.promotionId === undefined) return;
    const catalogVersion = await bumpCatalogVersion(ctx, orgId);
    await ctx.db.patch(product._id, { promotionId: undefined, catalogVersion });
  },
});

/* -------------------------------------------------------------------------
 * Migration from the previous scheme (a promotion targeted a tag or a
 * barcode; before that, a discount lived on the product).
 * ------------------------------------------------------------------------- */

/**
 * Whether any promotion still carries a legacy target: until the migration
 * runs, its products do not point at it and sell at list price, so the
 * promotions page asks for the conversion.
 */
export const hasUnmigratedPromotions = query({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    const orgId = await requireOrgId(ctx);
    const rows = await promotionRows(ctx, orgId);
    return rows.some((row) => row.target !== undefined);
  },
});

/** The unmigrated promotion that targeted exactly this tag or barcode. */
async function legacyPromotionFor(
  ctx: QueryCtx,
  orgId: string,
  target: { kind: "tag"; tag: string } | { kind: "product"; barcode: string },
) {
  return target.kind === "tag"
    ? await ctx.db
        .query("promotions")
        .withIndex("by_org_tag", (q) =>
          q.eq("orgId", orgId).eq("target.tag", target.tag),
        )
        .first()
    : await ctx.db
        .query("promotions")
        .withIndex("by_org_barcode", (q) =>
          q.eq("orgId", orgId).eq("target.barcode", target.barcode),
        )
        .first();
}

/**
 * The legacy fields a product row may still carry, all cleared together.
 * The whole-ticket opt-out is not one of them: it is the product's own
 * setting, which the catalog may have saved since, so it stays. Next to a
 * legacy discount it is also copied to the promotion that discount becomes
 * (see legacyPromotionIdFor), and the register charges what it did before.
 */
const CLEARED_LEGACY_FIELDS = {
  tags: undefined,
  discount: undefined,
};

function hasLegacyFields(product: Doc<"products">): boolean {
  return product.tags !== undefined || product.discount !== undefined;
}

/**
 * Decides which promotion a product from before the change belongs to,
 * by the priority the register applied then: the promotion that targeted
 * the product, else its own discount (turned into a promotion of its own,
 * named after it), else the first of its tags that had a promotion.
 */
async function legacyPromotionIdFor(
  ctx: MutationCtx,
  orgId: string,
  product: Doc<"products">,
): Promise<Id<"promotions"> | undefined> {
  const own = await legacyPromotionFor(ctx, orgId, {
    kind: "product",
    barcode: product.barcode,
  });
  if (own) return own._id;
  if (product.discount) {
    return await ctx.db.insert("promotions", {
      orgId,
      name: product.name,
      discount: product.discount,
      globalDiscountApplies:
        product.globalDiscountApplies === false ? false : undefined,
    });
  }
  for (const tag of product.tags ?? []) {
    const promotion = await legacyPromotionFor(ctx, orgId, {
      kind: "tag",
      tag,
    });
    if (promotion) return promotion._id;
  }
  return undefined;
}

/**
 * One-off conversion to the current scheme, one page of the catalog per
 * call so a 17k catalog stays under the per-mutation limits; the browser
 * loops on `continueCursor` until `isDone`. Every product gets the
 * promotion it sold with before (see legacyPromotionIdFor) and loses its
 * legacy fields; a removed product just loses them; a product that already
 * points at a promotion is left as it is. With the last page, the legacy
 * targets are cleared from the promotions, so a second run finds nothing
 * to convert. Idempotent.
 */
export const migrateLegacyPromotions = mutation({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const page = await ctx.db
      .query("products")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .paginate(args.paginationOpts);
    let converted = 0;
    // Any patch to a product on sale changes what the register's copy
    // holds (a legacy discount is part of it), so the version bumps once
    // per page that touched one; removed products are not in the copy.
    const catalogVersion = catalogVersionOnce(ctx, orgId);
    const clearLegacy = async (product: Doc<"products">) => {
      if (!hasLegacyFields(product)) return;
      await ctx.db.patch(product._id, {
        ...CLEARED_LEGACY_FIELDS,
        ...(product.deletedAt === undefined
          ? { catalogVersion: await catalogVersion() }
          : {}),
      });
    };
    for (const product of page.page) {
      if (product.deletedAt !== undefined || product.promotionId !== undefined) {
        await clearLegacy(product);
        continue;
      }
      const promotionId = await legacyPromotionIdFor(ctx, orgId, product);
      if (promotionId === undefined) {
        await clearLegacy(product);
        continue;
      }
      await ctx.db.patch(product._id, {
        ...CLEARED_LEGACY_FIELDS,
        promotionId,
        catalogVersion: await catalogVersion(),
      });
      converted++;
    }
    if (page.isDone) {
      for (const row of await promotionRows(ctx, orgId)) {
        if (row.target !== undefined) {
          await ctx.db.patch(row._id, { target: undefined });
        }
      }
    }
    return {
      converted,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});
