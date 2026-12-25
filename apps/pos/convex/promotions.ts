import {
  productDiscountProblem,
  PROMOTION_NAME_MAX_LENGTH,
  type ProductDiscount,
  type Promotion,
} from "@arca-sdk/core/invoice";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import * as Effect from "effect/Effect";
import { runOrgEffect } from "./effect";
import { requireOrgId } from "./auth";
import {
  bumpCatalogVersion,
  productForBarcode,
} from "./products";
import { productDiscountValidator } from "./schema";
import { keptOnScaleLabel, sellsByScaleLabel } from "../src/lib/barcodes";
import {
  InvalidPromotionError,
  ProductNotFoundError,
  PromotionTooLargeError,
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
  ScaleArticlePromotionError | PromotionAboveListPriceError | InvalidPromotionError
> {
  return Effect.gen(function* () {
    if (sellsByScaleLabel(product) && !keptOnScaleLabel(discount)) {
      return yield* new ScaleArticlePromotionError({
        productName: product.name,
      });
    }
    const reason = productDiscountProblem(discount, product.unitPriceCents);
    if (!reason) return;
    if (
      (reason === "above-list" && discount.kind === "price") ||
      (reason === "pack-above-list" && discount.kind === "pack")
    ) {
      return yield* new PromotionAboveListPriceError({
        productName: product.name,
        unitPriceCents: product.unitPriceCents,
        offer: discount,
      });
    }
    return yield* new InvalidPromotionError({ reason });
  });
}

/** The promotion as `applyPromotions` and the pages take it. */
export function toPromotion(row: Doc<"promotions">): Promotion {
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
  handler: (ctx) =>
    runOrgEffect(ctx, function* (orgId) {
      const rows = yield* Effect.promise(() => promotionRows(ctx, orgId));
      return yield* Effect.forEach(
        rows,
        (row) => Effect.promise(async () => {
          const members = await memberQuery(ctx, orgId, row._id).take(COUNTED_PRODUCTS_LIMIT + 1);
          return { id: row._id, count: members.length };
        }),
        { concurrency: 8 },
      );
    }),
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
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const name = args.name.trim();
      if (name === "" || name.length > PROMOTION_NAME_MAX_LENGTH) {
        return yield* new InvalidPromotionError({ reason: "name" });
      }
      const reason = productDiscountProblem(args.discount, Number.POSITIVE_INFINITY);
      if (reason) return yield* new InvalidPromotionError({ reason });

      const fields = {
        name,
        discount: args.discount,
        // Undefined deletes on patch. Only the opt-out is stored.
        globalDiscountApplies: args.globalDiscountApplies === false ? false : undefined,
      };
      const { id } = args;
      if (!id) return yield* Effect.promise(() => ctx.db.insert("promotions", { orgId, ...fields }));
      yield* requirePromotion(ctx, orgId, id);
      // A sale price or pack depends on the list price. An article without a
      // price takes a percentage only, so any other rule can clash with a member.
      if (args.discount.kind !== "percent") {
        const members = yield* Effect.promise(() =>
          memberQuery(ctx, orgId, id).take(MAX_VALIDATED_MEMBERS + 1),
        );
        if (members.length > MAX_VALIDATED_MEMBERS) {
          return yield* new PromotionTooLargeError({ limit: MAX_VALIDATED_MEMBERS });
        }
        for (const member of members) {
          yield* checkDiscountFitsProduct(args.discount, member);
        }
      }
      yield* Effect.promise(() => ctx.db.patch(id, fields));
      return id;
    }),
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
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const row = yield* Effect.promise(() => ctx.db.get(args.id));
      if (!row || row.orgId !== orgId) return { done: true };
      // Removed products are cleared too, so a revived one starts clean.
      const members = yield* Effect.promise(() =>
        ctx.db.query("products").withIndex("by_org_promotion", (q) =>
          q.eq("orgId", orgId).eq("promotionId", args.id),
        ).take(MEMBER_WRITE_BATCH + 1),
      );
      if (members.length > 0) {
        const catalogVersion = yield* bumpCatalogVersion(ctx, orgId);
        for (const member of members.slice(0, MEMBER_WRITE_BATCH)) {
          yield* Effect.promise(() =>
            ctx.db.patch(member._id, { promotionId: undefined, catalogVersion }),
          );
        }
      }
      if (members.length > MEMBER_WRITE_BATCH) return { done: false };
      yield* Effect.promise(() => ctx.db.delete(args.id));
      return { done: true };
    }),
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
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const promotion = yield* requirePromotion(ctx, orgId, args.promotionId);
      const barcode = args.barcode.trim();
      const product = yield* Effect.promise(() => productForBarcode(ctx, orgId, barcode));
      if (!product) return yield* new ProductNotFoundError({ barcode });
      const summary = { name: product.name, barcode: product.barcode };
      const currentId = product.promotionId;
      if (currentId === promotion._id) {
        return { status: "already" as const, product: summary };
      }
      if (currentId !== undefined && !args.move) {
        const current = yield* Effect.promise(() => ctx.db.get(currentId));
        if (current && current.orgId === orgId) {
          return {
            status: "conflict" as const,
            product: summary,
            currentPromotion: { id: current._id, name: current.name },
          };
        }
        // A dangling id (promotion deleted mid-removal) is no conflict.
      }
      yield* checkDiscountFitsProduct(promotion.discount, product);
      const catalogVersion = yield* bumpCatalogVersion(ctx, orgId);
      yield* Effect.promise(() =>
        ctx.db.patch(product._id, { promotionId: promotion._id, catalogVersion }),
      );
      return { status: "added" as const, product: summary };
    }),
});

/** Takes a product out of whatever promotion it is in. */
export const removeProductFromPromotion = mutation({
  args: { productId: v.id("products") },
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const product = yield* Effect.promise(() => ctx.db.get(args.productId));
      if (!product || product.orgId !== orgId) return yield* new ProductNotFoundError({});
      if (product.promotionId === undefined) return;
      const catalogVersion = yield* bumpCatalogVersion(ctx, orgId);
      yield* Effect.promise(() =>
        ctx.db.patch(product._id, { promotionId: undefined, catalogVersion }),
      );
    }),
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
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const page = yield* Effect.promise(() =>
        ctx.db.query("products").withIndex("by_org", (q) => q.eq("orgId", orgId))
          .paginate(args.paginationOpts),
      );
      let converted = 0;
      // Only rows visible at the register need a stamp. The first such row
      // increments the version and all subsequent rows share it.
      const version = yield* Effect.cached(bumpCatalogVersion(ctx, orgId));
      for (const product of page.page) {
        const active = product.deletedAt === undefined;
        const promotionId = active && product.promotionId === undefined
          ? yield* Effect.promise(() => legacyPromotionIdFor(ctx, orgId, product))
          : undefined;
        if (promotionId === undefined && !hasLegacyFields(product)) continue;
        const catalogVersion = active ? yield* version : undefined;
        yield* Effect.promise(() =>
          ctx.db.patch(product._id, {
            ...CLEARED_LEGACY_FIELDS,
            ...(promotionId === undefined ? {} : { promotionId }),
            ...(catalogVersion === undefined ? {} : { catalogVersion }),
          }),
        );
        if (promotionId !== undefined) converted++;
      }
      if (page.isDone) {
        const rows = yield* Effect.promise(() => promotionRows(ctx, orgId));
        for (const row of rows) {
          if (row.target !== undefined) {
            yield* Effect.promise(() => ctx.db.patch(row._id, { target: undefined }));
          }
        }
      }
      return { converted, isDone: page.isDone, continueCursor: page.continueCursor };
    }),
});
