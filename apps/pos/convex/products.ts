import {
  DEFAULT_IVA_RATE_ID,
  isValidIvaRateId,
  isValidProductDiscount,
  type Promotion,
} from "@arca-sdk/core/invoice";
import { detectNetContent, isValidNetContent } from "@arca-sdk/core/format";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import * as Effect from "effect/Effect";
import { requireOrgId } from "./auth";
import { mapConcurrent, runOrgEffect } from "./effect";
import { checkDiscountFitsProduct, requirePromotion, toPromotion } from "./promotions";
import { netContentValidator } from "./schema";
import { scaleTemplatesForOrg } from "./settings";
import {
  isScaleAmountKey,
  scanLookup,
  scaleTwinCodes,
  type ScaleTemplate,
} from "../src/lib/barcodes";
import { withPromotion } from "../src/lib/promotions";
import {
  CatalogNotEmptyError,
  InvalidProductError,
  LabelBatchTooLargeError,
  ProductNotFoundError,
  ProductDeletedError,
  ScaleTwinError,
} from "../src/lib/errors";
import { labelDataChanged, MAX_PICKED_PRODUCTS } from "../src/lib/labels";
import { PRODUCT_DESCRIPTION_MAX_LENGTH } from "../src/lib/store";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import type { FilterBuilder, WithoutSystemFields } from "convex/server";
import type { Infer } from "convex/values";

/**
 * Keeps only products still on sale. Removal is a `deletedAt` mark, not a
 * physical delete (see the schema), so every read that feeds the register,
 * the catalog page or the labels filters through here.
 */
function isActive(q: FilterBuilder<DataModel["products"]>) {
  return q.eq(q.field("deletedAt"), undefined);
}

/**
 * The row under this barcode, removed or not. At most one exists per
 * catalog: re-creating a removed barcode revives its row instead of adding
 * a second one (see createProduct), so `unique` never throws.
 */
async function productRowForBarcode(
  ctx: QueryCtx,
  orgId: string,
  barcode: string,
) {
  return await ctx.db
    .query("products")
    .withIndex("by_org_barcode", (q) =>
      q.eq("orgId", orgId).eq("barcode", barcode),
    )
    .unique();
}

/** The product on sale under this barcode, or null when unknown or removed. */
export async function productForBarcode(ctx: QueryCtx, orgId: string, barcode: string) {
  const product = await productRowForBarcode(ctx, orgId, barcode);
  return product !== null && product.deletedAt === undefined ? product : null;
}

/**
 * Refuses a new scale article whose PLU is already on sale under another
 * code its labels look up (see scaleTwinCodes): a label would only ever
 * find one of the two.
 */
function checkNoScaleTwin(
  ctx: QueryCtx,
  orgId: string,
  barcode: string,
  scaleTemplates: readonly ScaleTemplate[],
): Effect.Effect<void, ScaleTwinError> {
  return Effect.gen(function* () {
    for (const twin of scaleTwinCodes(barcode, scaleTemplates)) {
      const product = yield* Effect.promise(() =>
        productForBarcode(ctx, orgId, twin),
      );
      if (product) {
        return yield* new ScaleTwinError({
          barcode,
          twinBarcode: twin,
          twinName: product.name,
        });
      }
    }
  });
}

/** The catalog fields a product is created or revived with. */
type ProductFields = Omit<
  WithoutSystemFields<Doc<"products">>,
  | "orgId"
  | "barcode"
  | "stockQuantity"
  | "storeReserved"
  | "deletedAt"
  | "labelChangedAt"
  | "labelPending"
  | "catalogVersion"
>;

/** The stamp every write that changes what a label prints applies. */
function labelChangedNow() {
  return { labelChangedAt: Date.now(), labelPending: true as const };
}

/**
 * Puts a product on sale under a barcode nobody sells right now. When the
 * barcode belonged to a removed product (`removed`), that row is revived in
 * place so its id, and with it the stock ledger, stays the same; the fields
 * and the stock are still those of a brand-new product (the old discount,
 * weight or count do not leak back) and the opening count is journaled.
 * `catalogVersion` is the version the calling mutation bumped the catalog
 * to (see bumpCatalogVersion).
 */
async function createProduct(
  ctx: MutationCtx,
  orgId: string,
  barcode: string,
  fields: ProductFields,
  stockQuantity: number | undefined,
  removed: Doc<"products"> | null,
  catalogVersion: number,
): Promise<Id<"products">> {
  const row = {
    orgId,
    barcode,
    ...fields,
    stockQuantity,
    catalogVersion,
    ...labelChangedNow(),
  };
  let productId: Id<"products">;
  if (removed) {
    productId = removed._id;
    await ctx.db.replace(productId, row);
  } else {
    productId = await ctx.db.insert("products", row);
  }
  if (stockQuantity !== undefined) {
    await ctx.db.insert("stockMovements", {
      orgId,
      productId,
      delta: stockQuantity,
      reason: "initial",
    });
  }
  return productId;
}

/**
 * The calling business's catalog, one page at a time in creation order. A
 * migrated catalog holds tens of thousands of products, more than a single
 * query result may return, so nothing loads the whole list anymore: the POS
 * looks barcodes up one by one and the catalog page pages and searches.
 */
export const listProducts = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await ctx.db
      .query("products")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .filter(isActive)
      .paginate(args.paginationOpts);
  },
});

/**
 * Which products the labels page lists: the pending ones (the label queue),
 * those whose label data changed at or after `since`, or all of them.
 * `pendingOnly` wins over `since`. The page now only asks for the queue
 * (and searches the whole catalog); `since`, the unfiltered list and the
 * filter on searchProducts are for labels pages loaded before it dropped
 * its period picker, and can go once those have reloaded.
 */
const labelFilterArgs = {
  pendingOnly: v.optional(v.boolean()),
  since: v.optional(v.number()),
};

type LabelFilter = { pendingOnly?: boolean; since?: number };

/** Rejects NaN and the like so an index range is never built from them. */
function checkLabelFilter(filter: LabelFilter) {
  if (filter.since !== undefined && !Number.isFinite(filter.since)) {
    throw new Error("Fecha inválida.");
  }
}

/** The on-sale products `filter` keeps, as a filter expression. */
function matchesLabelFilter(
  q: FilterBuilder<DataModel["products"]>,
  filter: LabelFilter,
) {
  if (filter.pendingOnly) {
    return q.and(isActive(q), q.eq(q.field("labelPending"), true));
  }
  if (filter.since !== undefined) {
    return q.and(isActive(q), q.gte(q.field("labelChangedAt"), filter.since));
  }
  return isActive(q);
}

/**
 * The catalog for the labels page: the products `filter` keeps, the one
 * whose label data changed most recently first, one page at a time, so a
 * cashier can print what a price update or a delivery touched. Rows from
 * before labelChangedAt existed have no timestamp: they close the
 * unfiltered list, never match a cutoff and are never pending.
 */
export const listProductsForLabels = query({
  args: { ...labelFilterArgs, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    checkLabelFilter(args);
    const { since } = args;
    const products = args.pendingOnly
      ? ctx.db
          .query("products")
          .withIndex("by_org_label_pending", (q) =>
            q.eq("orgId", orgId).eq("labelPending", true),
          )
      : ctx.db
          .query("products")
          .withIndex("by_org_label_changed", (q) =>
            since === undefined
              ? q.eq("orgId", orgId)
              : q.eq("orgId", orgId).gte("labelChangedAt", since),
          );
    return await products
      .order("desc")
      .filter(isActive)
      .paginate(args.paginationOpts);
  },
});

/** Guards the by-id reads against a list longer than the page can pick. */
function checkPickedCount(count: number) {
  return count > MAX_PICKED_PRODUCTS
    ? Effect.fail(new LabelBatchTooLargeError({ limit: MAX_PICKED_PRODUCTS }))
    : Effect.void;
}

/**
 * Takes products out of the label queue after their labels were printed.
 * Each entry carries the labelChangedAt of the data that went on paper: a
 * product edited after that (while the print dialog was open, say) keeps
 * its pending mark, because the label just printed is already stale.
 * Unknown, removed or foreign ids are skipped. Returns the ids it cleared.
 */
export const markLabelsPrinted = mutation({
  args: {
    printed: v.array(
      v.object({
        id: v.id("products"),
        labelChangedAt: v.optional(v.number()),
      }),
    ),
  },
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      yield* checkPickedCount(args.printed.length);
      const cleared: Id<"products">[] = [];
      for (const { id, labelChangedAt } of args.printed) {
        const product = yield* Effect.promise(() => ctx.db.get(id));
        if (
          !product ||
          product.orgId !== orgId ||
          product.deletedAt !== undefined ||
          product.labelPending !== true ||
          product.labelChangedAt !== labelChangedAt
        ) {
          continue;
        }
        yield* Effect.promise(() => ctx.db.patch(id, { labelPending: undefined }));
        cleared.push(id);
      }
      return cleared;
    }),
});

/** What the register's copy holds of a product on sale. */
function catalogEntry(product: Doc<"products">) {
  return {
    _id: product._id,
    barcode: product.barcode,
    name: product.name,
    unitPriceCents: product.unitPriceCents,
    discount: product.discount,
    globalDiscountApplies: product.globalDiscountApplies,
    promotionId: product.promotionId,
  };
}

/**
 * The compact projection the register keeps in memory: id, barcode, name,
 * price, promotion (and a legacy own discount) of every product, one page
 * at a time. The register loads the pages once (one-shot queries, not
 * subscriptions), builds the typo-tolerant name index plus a barcode map
 * from them and, when catalogVersion changes, applies catalogChanges to
 * both. Scans and name hits resolve against this copy (so the register
 * keeps ringing up items while the network is down); the server prices
 * every line again from the live catalog when the ticket is billed. About
 * 75 bytes per product, so a 17k catalog is roughly 1.3 MB.
 *
 * `version` is the catalog version as this page was read. The pages are
 * read one after the other, so they may straddle catalog edits; every edit
 * made after the first page was read carries a later version, so the copy
 * holds every change up to the first page's version and asks catalogChanges
 * for the rest. `counter` names the counter behind `version` (see
 * catalogVersionNow).
 */
export const searchEntries = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const page = await ctx.db
      .query("products")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .filter(isActive)
      .paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page.map(catalogEntry),
      ...(await catalogVersionNow(ctx, orgId)),
    };
  },
});

/**
 * What changed in the register's copy after catalog version `since`: every
 * product stamped past it (see `catalogVersion` in the schema), in version
 * order, one page at a time. A removed product comes as
 * `{ _id, removed: true }` so the copy drops it. `version` and `counter`
 * work as in searchEntries: a product edited while the pages are read
 * moves past the pages already read and comes again in a later one, so
 * once every page is applied the copy holds every change up to the first
 * page's version.
 */
export const catalogChanges = query({
  args: { since: v.number(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    if (!Number.isFinite(args.since)) throw new Error("Versión inválida.");
    const page = await ctx.db
      .query("products")
      .withIndex("by_org_catalog_version", (q) =>
        q.eq("orgId", orgId).gt("catalogVersion", args.since),
      )
      .paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page.map((product) =>
        product.deletedAt === undefined
          ? catalogEntry(product)
          : { _id: product._id, removed: true as const },
      ),
      ...(await catalogVersionNow(ctx, orgId)),
    };
  },
});

async function catalogVersionRow(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("catalogVersions")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/**
 * The catalog version and the counter it comes from (its row's id, null
 * before the first edit). A register keeps its copy between visits, so it
 * may hold versions of a counter that is gone (a database reset starts a
 * new one from 1): those say nothing about the new one.
 */
async function catalogVersionNow(ctx: QueryCtx, orgId: string) {
  const row = await catalogVersionRow(ctx, orgId);
  return { version: row?.version ?? 0, counter: row?._id ?? null };
}

/** Changes whenever searchEntries would (see catalogVersions in the schema). */
export const catalogVersion = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    return (await catalogVersionNow(ctx, orgId)).version;
  },
});

/**
 * Call after any change to a name, barcode, price or promotion (not
 * stock), and stamp every product the mutation changed that way, removed
 * ones included, with the version returned (`catalogVersion: version`) so
 * catalogChanges hands it to the registers. Call it once per mutation.
 */
export const bumpCatalogVersion = Effect.fnUntraced(function* (
  ctx: MutationCtx,
  orgId: string,
) {
  const row = yield* Effect.promise(() => catalogVersionRow(ctx, orgId));
  if (row) {
    const version = row.version + 1;
    yield* Effect.promise(() => ctx.db.patch(row._id, { version }));
    return version;
  }
  yield* Effect.promise(() => ctx.db.insert("catalogVersions", { orgId, version: 1 }));
  return 1;
});

/** Whether the calling business has any product on sale (for the empty states). */
export const hasProducts = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    return (await hasActiveProducts(ctx, orgId)) !== null;
  },
});

/** The first product still on sale, or null for an empty (or fully removed) catalog. */
async function hasActiveProducts(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("products")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .filter(isActive)
    .first();
}

/** The product with this exact barcode, or null: the scan-time lookup. */
export const productByBarcode = query({
  args: { barcode: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const barcode = args.barcode.trim();
    if (barcode === "") return null;
    return await productForBarcode(ctx, orgId, barcode);
  },
});

/** Share the bounded, indexed lookup between the register and checkout. */
export async function productsForBarcodes(ctx: QueryCtx, orgId: string, barcodes: string[]) {
  const found = await mapConcurrent(new Set(barcodes), (barcode) =>
    productForBarcode(ctx, orgId, barcode),
  );
  return found.filter((product) => product !== null);
}

/** Exact catalog matches only, omitting unknown and deleted products. */
export const productsByBarcodes = query({
  args: { barcodes: v.array(v.string()) },
  handler: async (ctx, args) =>
    productsForBarcodes(ctx, await requireOrgId(ctx), args.barcodes),
});

/**
 * One snapshot of the prices and discounts the register is about to charge.
 * A literal match always wins (resolveScan). Only misses need alternate
 * spellings or a scale layout. Only promotions used by these products can
 * affect the ticket. Missing promotions are ignored as at scan time.
 */
export async function cartPricingForOrg(ctx: QueryCtx, orgId: string, codes: string[]) {
  const products = await productsForBarcodes(ctx, orgId, codes);
  const found = new Set(products.map((product) => product.barcode));
  const missing = codes.filter((code) => !found.has(code));
  const templates = missing.length ? await scaleTemplatesForOrg(ctx, orgId) : [];
  if (missing.length) {
    const tried = new Set(codes);
    const alternatives = missing.flatMap((code) =>
      scanLookup(code, templates).barcodes.filter((barcode) => !tried.has(barcode)),
    );
    products.push(...(await productsForBarcodes(ctx, orgId, alternatives)));
  }

  const ids = new Set(products.flatMap((p) => (p.promotionId ? [p.promotionId] : [])));
  const rows = await mapConcurrent(ids, (id) => ctx.db.get(id));
  const promotions = new Map<Id<"promotions">, Promotion>();
  for (const row of rows) {
    if (row?.orgId === orgId) promotions.set(row._id, toPromotion(row));
  }
  return {
    templates,
    // Leave stock, costs, store descriptions and images in the database.
    catalog: products.map((product) => {
      const promotion = product.promotionId && promotions.get(product.promotionId);
      return withPromotion(
        {
          barcode: product.barcode,
          name: product.name,
          unitPriceCents: product.unitPriceCents,
          ivaRateId: product.ivaRateId,
          promotionId: product.promotionId,
          discount: product.discount,
          globalDiscountApplies: product.globalDiscountApplies,
        },
        promotion ? [promotion] : [],
      );
    }),
  };
}

export const cartPricing = query({
  args: { codes: v.array(v.string()) },
  handler: async (ctx, args) =>
    cartPricingForOrg(ctx, await requireOrgId(ctx), args.codes),
});

/** Unknown, removed and other businesses' products are absent from both views. */
function activeProductsById(ctx: QueryCtx, ids: Id<"products">[]) {
  return runOrgEffect(ctx, function* (orgId) {
    yield* checkPickedCount(ids.length);
    const found = yield* Effect.forEach(
      new Set(ids),
      (id) => Effect.promise(() => ctx.db.get(id)),
      { concurrency: 16 },
    );
    return found.filter(
      (product): product is Doc<"products"> =>
        product !== null &&
        product.orgId === orgId &&
        product.deletedAt === undefined,
    );
  });
}

/** Live label picks, including the timestamp needed by markLabelsPrinted. */
export const productsByIds = query({
  args: { ids: v.array(v.id("products")) },
  handler: (ctx, { ids }) => activeProductsById(ctx, ids),
});

/** F3 already has the local catalog. Only tracked stock goes over the wire. */
export const stockByIds = query({
  args: { ids: v.array(v.id("products")) },
  handler: async (ctx, { ids }) => {
    const products = await activeProductsById(ctx, ids);
    return products.flatMap(({ _id, stockQuantity }) =>
      stockQuantity === undefined ? [] : [{ _id, stockQuantity }],
    );
  },
});

/**
 * The articles on sale without a price (see sellsByScaleLabel), for the
 * scale settings: they only sell through labels that bring the amount, so
 * a change of layouts that leaves one without such a label has to warn.
 * Only scale codes may be priceless, so the index range holds at most one
 * row per PLU the scale has.
 */
export const listProductsWithoutPrice = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const products = await ctx.db
      .query("products")
      .withIndex("by_org_price", (q) =>
        q.eq("orgId", orgId).eq("unitPriceCents", 0).eq("deletedAt", undefined),
      )
      .collect();
    return products.map(({ barcode, name }) => ({ barcode, name }));
  },
});

/** Most results a catalog search returns; refine the term to see the rest. */
const SEARCH_LIMIT = 50;

/**
 * Catalog search for the catalog page. A term made only of digits is
 * treated as the start of a barcode (index range on by_org_barcode); any
 * other term is a full-text search on the name, where the last word may be
 * a prefix ("garrap" finds GARRAPINADAS), after the product whose whole
 * barcode it is, so a scanned code with letters finds its product too.
 */
export const searchProducts = query({
  args: {
    term: v.string(),
    /** Sent by labels pages from before the search spanned the whole catalog (see labelFilterArgs). */
    ...labelFilterArgs,
  },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const term = args.term.trim();
    checkLabelFilter(args);
    if (term === "") return [];
    if (/^\d+$/.test(term)) {
      return await ctx.db
        .query("products")
        .withIndex("by_org_barcode", (q) =>
          q.eq("orgId", orgId).gte("barcode", term).lt("barcode", `${term}\uffff`),
        )
        .filter((q) => matchesLabelFilter(q, args))
        .take(SEARCH_LIMIT);
    }
    const byCode = await ctx.db
      .query("products")
      .withIndex("by_org_barcode", (q) =>
        q.eq("orgId", orgId).eq("barcode", term),
      )
      .filter((q) => matchesLabelFilter(q, args))
      .first();
    const byName = await ctx.db
      .query("products")
      .withSearchIndex("search_name", (q) =>
        q.search("name", term).eq("orgId", orgId),
      )
      .filter((q) => matchesLabelFilter(q, args))
      .take(SEARCH_LIMIT);
    if (byCode === null) return byName;
    return [
      byCode,
      ...byName.filter((product) => product._id !== byCode._id),
    ].slice(0, SEARCH_LIMIT);
  },
});

/**
 * Trims and validates the fields every product write shares. A price of
 * zero means no price (see sellsByScaleLabel): only accepted for a code
 * whose labels, under one of `scaleTemplates`, bring the amount.
 */
function validateProductFields(
  args: {
    barcode: string;
    name: string;
    unitPriceCents: number;
    ivaRateId?: number;
  },
  scaleTemplates: readonly ScaleTemplate[] = [],
): Effect.Effect<
  { barcode: string; name: string; ivaRateId: number },
  InvalidProductError
> {
  return Effect.gen(function* () {
    const barcode = args.barcode.trim();
    const name = args.name.trim();
    if (barcode === "") {
      return yield* new InvalidProductError({ reason: "barcode-missing" });
    }
    if (name === "") {
      return yield* new InvalidProductError({ reason: "name-missing" });
    }
    const priceOk =
      Number.isInteger(args.unitPriceCents) &&
      (args.unitPriceCents > 0 ||
        (args.unitPriceCents === 0 &&
          isScaleAmountKey(barcode, scaleTemplates)));
    if (!priceOk) {
      return yield* new InvalidProductError({ reason: "price-not-positive" });
    }
    const ivaRateId = args.ivaRateId ?? DEFAULT_IVA_RATE_ID;
    if (!isValidIvaRateId(ivaRateId)) {
      return yield* new InvalidProductError({ reason: "iva-rate-unknown" });
    }
    return { barcode, name, ivaRateId };
  });
}

/**
 * Creates or updates the product with the given barcode. The barcode is the
 * natural key within a business's catalog, so saving an existing code edits that
 * product instead of duplicating it; a code that was removed is created
 * again from scratch (the register and the form both treat it as unknown).
 */
export const upsertProduct = mutation({
  args: {
    barcode: v.string(),
    name: v.string(),
    unitPriceCents: v.number(),
    ivaRateId: v.optional(v.number()),
    /**
     * What the business pays for one unit: a number of cents sets it,
     * `null` clears it, absent leaves it alone (a page loaded before the
     * field existed sends none, and must not wipe a cost loaded since).
     */
    costPriceCents: v.optional(v.union(v.number(), v.null())),
    /** Net content in base units; absent (or omitted on update) clears it. */
    netContent: v.optional(netContentValidator),
    /**
     * The promotion the product belongs to: an id sets it (checked against
     * the price being saved), `null` takes the product out of its
     * promotion, absent leaves it alone.
     */
    promotionId: v.optional(v.union(v.id("promotions"), v.null())),
    /**
     * Whether the whole-ticket discount reaches the product at all: false
     * opts it out, true opts it back in, absent leaves it alone (a register
     * loaded before the setting existed sends none).
     */
    globalDiscountApplies: v.optional(v.boolean()),
    /**
     * On create: the opening count (absent → stock not tracked). On update:
     * an explicit correction to the counted total, `null` to stop tracking,
     * or absent to leave stock alone — routine edits (price, discount) must
     * not rewrite a count that concurrent sales may have moved. Day-to-day
     * additions go through stock.receiveStock as deltas instead.
     */
    stockQuantity: v.optional(v.union(v.number(), v.null())),
    /**
     * The product an editor opened, when it edits one rather than creating
     * it: once that product is deleted the save is refused instead of
     * bringing it back. The catalog's panel only closes when its query
     * reports the deletion, and a save can reach the server first.
     */
    productId: v.optional(v.id("products")),
    /**
     * How the online store shows the product: whether it is published
     * (when the store lists only published products) and the description
     * under its name, empty for none. Absent leaves both alone, and so does
     * an absent description: the scan form only sets `published`, the
     * editor panel sends both.
     */
    storeListing: v.optional(
      v.object({
        published: v.boolean(),
        description: v.optional(v.string()),
      }),
    ),
  },
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const scaleTemplates = yield* Effect.promise(() =>
        scaleTemplatesForOrg(ctx, orgId),
      );
      const { barcode, name, ivaRateId } = yield* validateProductFields(
        args,
        scaleTemplates,
      );
      // The labels of such a code bring the amount, so the article keeps no
      // price of its own (see isScaleAmountKey): the form locks the field,
      // and a page loaded before it did may still send one.
      const scaleKey = isScaleAmountKey(barcode, scaleTemplates);
      const unitPriceCents = scaleKey ? 0 : args.unitPriceCents;
      const row = yield* Effect.promise(() =>
        productRowForBarcode(ctx, orgId, barcode),
      );
      const current = row && row.deletedAt === undefined ? row : undefined;
      if (args.productId !== undefined && current?._id !== args.productId) {
        return yield* new ProductDeletedError();
      }
      // A scale article that stays in its promotion keeps it even when the
      // rule is not a percentage, as clearScalePlaceholderPrices leaves it:
      // its labels drop such a rule (scannedLine) and the pages flag it, so
      // an edit that takes the price away is not refused over it.
      const keepsPromotion =
        scaleKey && current?.promotionId === args.promotionId;
      if (args.promotionId && !keepsPromotion) {
        const promotion = yield* requirePromotion(
          ctx,
          orgId,
          args.promotionId,
        );
        yield* checkDiscountFitsProduct(promotion.discount, {
          name,
          unitPriceCents,
        });
      }
      if (
        typeof args.costPriceCents === "number" &&
        !(Number.isInteger(args.costPriceCents) && args.costPriceCents > 0)
      ) {
        return yield* new InvalidProductError({
          reason: "cost-not-positive",
        });
      }
      if (
        args.netContent !== undefined &&
        !isValidNetContent(args.netContent)
      ) {
        return yield* new InvalidProductError({
          reason: "net-content-invalid",
        });
      }
      if (
        typeof args.stockQuantity === "number" &&
        !Number.isInteger(args.stockQuantity)
      ) {
        return yield* new InvalidProductError({
          reason: "stock-not-integer",
        });
      }
      if (current?.storeReserved && args.stockQuantity === null) {
        return yield* new InvalidProductError({ reason: "store-reservation" });
      }
      const storeListing = args.storeListing && {
        published: args.storeListing.published,
        description: args.storeListing.description?.trim(),
      };
      if (storeListing?.published && unitPriceCents === 0) {
        return yield* new InvalidProductError({
          reason: "store-without-price",
        });
      }
      if (
        storeListing?.description !== undefined &&
        storeListing.description.length > PRODUCT_DESCRIPTION_MAX_LENGTH
      ) {
        return yield* new InvalidProductError({
          reason: "store-description-too-long",
        });
      }

      const fields = {
        name,
        unitPriceCents,
        ivaRateId,
        // Undefined deletes on patch, so saving without a content clears it.
        // The legacy weight field is dropped as well: the form loaded it as
        // grams, so it is already in netContent. A legacy own discount is not
        // touched here: promotions.migrateLegacyPromotions converts it.
        netContent: args.netContent,
        weightGrams: undefined,
        ...(args.costPriceCents === undefined
          ? {}
          : { costPriceCents: args.costPriceCents ?? undefined }),
        ...(args.promotionId === undefined
          ? {}
          : { promotionId: args.promotionId ?? undefined }),
        // Only stored when opted out; undefined deletes it on patch.
        ...(args.globalDiscountApplies === undefined
          ? {}
          : {
              globalDiscountApplies: args.globalDiscountApplies
                ? undefined
                : false,
            }),
        // Only stored when published, like labelPending; an empty
        // description is no description.
        ...(storeListing === undefined
          ? {}
          : {
              storePublished: storeListing.published
                ? (true as const)
                : undefined,
              ...(storeListing.description === undefined
                ? {}
                : { description: storeListing.description || undefined }),
            }),
      };

      const catalogVersion = yield* bumpCatalogVersion(ctx, orgId);
      if (current) {
        // Only a change to what the label prints asks for a new label: saving
        // a discount or a stock correction leaves the shelf as it is.
        yield* Effect.promise(() =>
          ctx.db.patch(current._id, {
            ...fields,
            catalogVersion,
            ...(labelDataChanged(current, fields) ? labelChangedNow() : {}),
          }),
        );
        yield* Effect.promise(() =>
          correctStock(ctx, current, args.stockQuantity),
        );
        return current._id;
      }
      yield* checkNoScaleTwin(ctx, orgId, barcode, scaleTemplates);
      return yield* Effect.promise(() =>
        createProduct(
          ctx,
          orgId,
          barcode,
          fields,
          args.stockQuantity ?? undefined,
          row,
          catalogVersion,
        ),
      );
    }),
});

/**
 * Applies an explicit stock correction to an existing product: sets the
 * counted total (journaling counted − previous), `null` stops tracking, and
 * `undefined` leaves stock untouched.
 */
async function correctStock(
  ctx: MutationCtx,
  product: Doc<"products">,
  total: number | null | undefined,
) {
  if (total === undefined) return;
  if (total === null) {
    if (product.stockQuantity !== undefined) {
      await ctx.db.patch(product._id, { stockQuantity: undefined });
    }
    return;
  }
  const wasTracked = product.stockQuantity !== undefined;
  const delta = total - (product.stockQuantity ?? 0);
  if (wasTracked && delta === 0) return;
  await ctx.db.patch(product._id, { stockQuantity: total });
  await ctx.db.insert("stockMovements", {
    orgId: product.orgId,
    productId: product._id,
    delta,
    reason: wasTracked ? "correction" : "initial",
  });
}

/**
 * Largest slice the browser may send per importProducts call: 500 products
 * stay far below Convex's per-mutation write and argument limits even when
 * every one is new and also journals an opening stock movement.
 */
const IMPORT_BATCH_LIMIT = 500;

/**
 * Bulk upsert used to migrate a catalog from another system (see
 * src/lib/legacy-catalog.ts). A barcode already in the catalog gets its name,
 * price and IVA rate overwritten but keeps its promotion and stock (the
 * count in the POS is the live one); a new barcode is created with the
 * imported count as its opening stock. Re-running an import is therefore
 * safe: it converges instead of duplicating. A code whose scale labels
 * bring the amount comes in without a price, as upsertProduct saves it.
 *
 * A legacy own discount still on the row is re-checked against the imported
 * price: a sale price or a pack that is no longer below the new list price
 * would charge *more* than list, so it is cleared instead (reported in
 * `discountsCleared`) — the import must not fail on one stale promo among
 * hundreds of rows. (The promotion a product belongs to is not touched:
 * the register skips it on its own while it is not a discount, and the
 * promotions page flags the product.)
 */
export const importProducts = mutation({
  args: {
    products: v.array(
      v.object({
        barcode: v.string(),
        name: v.string(),
        unitPriceCents: v.number(),
        ivaRateId: v.optional(v.number()),
        stockQuantity: v.optional(v.number()),
      }),
    ),
  },
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      // The page sends slices of this size and drops repeated codes (see
      // parseLegacyCatalog), so an oversized or repeated batch is a bug.
      if (args.products.length > IMPORT_BATCH_LIMIT) {
        return yield* Effect.die(
          new Error(
            `Cada lote admite hasta ${IMPORT_BATCH_LIMIT} productos.`,
          ),
        );
      }

      // A scale article may come without a price, one whose labels bring the
      // amount keeps none, and each goes under one code only, as in
      // upsertProduct.
      const scaleTemplates = yield* Effect.promise(() =>
        scaleTemplatesForOrg(ctx, orgId),
      );
      let created = 0;
      let updated = 0;
      let discountsCleared = 0;
      const seen = new Set<string>();
      // A re-run that changes no name or price must not send the catalog to
      // every register again, so only rows that change for them are stamped.
      const catalogVersion = yield* Effect.cached(bumpCatalogVersion(ctx, orgId));
      for (const item of args.products) {
        // A batch holds many products, so its errors name the one at fault.
        const { barcode, name, ivaRateId } = yield* validateProductFields(
          item,
          scaleTemplates,
        ).pipe(
          Effect.mapError((error) =>
            item.barcode.trim() === ""
              ? error
              : new InvalidProductError({
                  reason: error.reason,
                  barcode: item.barcode.trim(),
                }),
          ),
        );
        const unitPriceCents = isScaleAmountKey(barcode, scaleTemplates)
          ? 0
          : item.unitPriceCents;
        if (seen.has(barcode)) {
          return yield* Effect.die(
            new Error(`Código de barras repetido en el lote: ${barcode}.`),
          );
        }
        seen.add(barcode);
        if (
          item.stockQuantity !== undefined &&
          !Number.isInteger(item.stockQuantity)
        ) {
          return yield* new InvalidProductError({
            reason: "stock-not-integer",
            barcode,
          });
        }

        // The legacy names carry the pack size ("Yerba mate 1kg"); a row that
        // already has a content keeps it, since it may have been set by hand.
        const detected = detectNetContent(name);
        const row = yield* Effect.promise(() =>
          productRowForBarcode(ctx, orgId, barcode),
        );
        if (row && row.deletedAt === undefined) {
          const fields = { name, unitPriceCents, ivaRateId };
          const hasContent =
            row.netContent !== undefined || row.weightGrams !== undefined;
          const content =
            hasContent || !detected ? {} : { netContent: detected };
          const staleDiscount =
            row.discount !== undefined &&
            !isValidProductDiscount(row.discount, unitPriceCents);
          if (staleDiscount) discountsCleared++;
          const entryChanged =
            row.name !== name ||
            row.unitPriceCents !== unitPriceCents ||
            staleDiscount;
          // A re-run that changes nothing must not queue every product for a
          // new label, so the timestamp only moves with the data.
          const version = entryChanged
            ? yield* catalogVersion
            : undefined;
          yield* Effect.promise(() =>
            ctx.db.patch(row._id, {
              ...fields,
              ...content,
              ...(staleDiscount ? { discount: undefined } : {}),
              ...(version === undefined ? {} : { catalogVersion: version }),
              ...(labelDataChanged(row, { ...row, ...fields, ...content })
                ? labelChangedNow()
                : {}),
            }),
          );
          updated++;
          continue;
        }
        // Reads this batch's own inserts too, so a batch with both codes
        // fails.
        yield* checkNoScaleTwin(ctx, orgId, barcode, scaleTemplates);
        const version = yield* catalogVersion;
        yield* Effect.promise(() =>
          createProduct(
            ctx,
            orgId,
            barcode,
            {
              name,
              unitPriceCents,
              ivaRateId,
              netContent: detected,
            },
            item.stockQuantity,
            row,
            version,
          ),
        );
        created++;
      }
      return { created, updated, discountsCleared };
    }),
});

/**
 * Takes a product off sale. The row stays, marked with `deletedAt`, so the
 * stock ledger keeps resolving and the barcode can be created again later;
 * from here on no query serves it and a ticket line with its code is
 * refused at billing time. Removing an already removed product is a no-op.
 */
export const removeProduct = mutation({
  args: { id: v.id("products") },
  handler: (ctx, args) =>
    runOrgEffect(ctx, function* (orgId) {
      const product = yield* Effect.promise(() => ctx.db.get(args.id));
      if (!product || product.orgId !== orgId) return yield* new ProductNotFoundError({});
      if (product.deletedAt !== undefined) return;
      if (product.storeReserved) {
        return yield* new InvalidProductError({ reason: "store-reservation" });
      }
      const catalogVersion = yield* bumpCatalogVersion(ctx, orgId);
      yield* Effect.promise(() => ctx.db.patch(args.id, { deletedAt: Date.now(), catalogVersion }));
    }),
});

/** ivaRateId: 3 = 0%, 4 = 10,5%, 5 = 21% — illustrative rates for the demo. */
const DEMO_PRODUCTS: {
  barcode: string;
  name: string;
  unitPriceCents: number;
  ivaRateId: number;
  netContent?: Infer<typeof netContentValidator>;
  /** The name of the DEMO_PROMOTIONS entry the product belongs to. */
  promotion?: string;
  stockQuantity?: number;
}[] = [
  { barcode: "1234", name: "Leche entera 1L", unitPriceCents: 185_000, ivaRateId: 3, netContent: { quantity: 1000, unit: "ml" }, stockQuantity: 36 },
  { barcode: "5678", name: "Pan lactal 460g", unitPriceCents: 299_000, ivaRateId: 4, netContent: { quantity: 460, unit: "g" }, stockQuantity: 12 },
  { barcode: "7790001000101", name: "Yerba mate 1kg", unitPriceCents: 845_000, ivaRateId: 4, netContent: { quantity: 1000, unit: "g" } },
  { barcode: "7790001000102", name: "Azúcar 1kg", unitPriceCents: 162_000, ivaRateId: 4, netContent: { quantity: 1000, unit: "g" } },
  { barcode: "7790001000103", name: "Aceite de girasol 900ml", unitPriceCents: 378_000, ivaRateId: 4, netContent: { quantity: 900, unit: "ml" }, promotion: "Aceite 2 x $6.500" },
  { barcode: "7790001000104", name: "Arroz largo fino 1kg", unitPriceCents: 214_000, ivaRateId: 4, netContent: { quantity: 1000, unit: "g" } },
  { barcode: "7790001000105", name: "Fideos spaghetti 500g", unitPriceCents: 149_000, ivaRateId: 4, netContent: { quantity: 500, unit: "g" } },
  { barcode: "7790001000106", name: "Galletitas surtidas 300g", unitPriceCents: 265_000, ivaRateId: 5, netContent: { quantity: 300, unit: "g" }, promotion: "Surtidas -20%" },
  { barcode: "7790001000107", name: "Gaseosa cola 2.25L", unitPriceCents: 420_000, ivaRateId: 5, netContent: { quantity: 2250, unit: "ml" }, promotion: "Gaseosa 2x1" },
  { barcode: "7790001000109", name: "Galletitas de chocolate 300g", unitPriceCents: 265_000, ivaRateId: 5, netContent: { quantity: 300, unit: "g" }, promotion: "Galletitas 2 x $4.500" },
  { barcode: "7790001000110", name: "Galletitas de vainilla 300g", unitPriceCents: 265_000, ivaRateId: 5, netContent: { quantity: 300, unit: "g" }, promotion: "Galletitas 2 x $4.500" },
  { barcode: "7790001000108", name: "Queso cremoso x kg", unitPriceCents: 1_290_000, ivaRateId: 5, netContent: { quantity: 1000, unit: "g" } },
];

/** One promotion per kind: the cookies share one (mix any two flavours), three hold a single product. */
const DEMO_PROMOTIONS: {
  name: string;
  discount: Doc<"promotions">["discount"];
  globalDiscountApplies?: boolean;
}[] = [
  { name: "Galletitas 2 x $4.500", discount: { kind: "pack", units: 2, packPriceCents: 450_000 } },
  { name: "Aceite 2 x $6.500", discount: { kind: "pack", units: 2, packPriceCents: 650_000 } },
  { name: "Surtidas -20%", discount: { kind: "percent", percent: 20 } },
  { name: "Gaseosa 2x1", discount: { kind: "nForM", buy: 2, pay: 1 }, globalDiscountApplies: false },
];

/**
 * Fills an empty catalog with demo products and their promotions so the POS
 * can be tried immediately.
 */
export const seedDemoProducts = mutation({
  args: {},
  handler: (ctx) =>
    runOrgEffect(ctx, function* (orgId) {
      const active = yield* Effect.promise(() => hasActiveProducts(ctx, orgId));
      if (active) return yield* new CatalogNotEmptyError();
      const existing = yield* Effect.promise(() =>
        ctx.db.query("promotions").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect(),
      );
      const promotionIds = new Map<string, Id<"promotions">>();
      for (const promotion of DEMO_PROMOTIONS) {
        // A demo promotion left from an earlier seed is kept, not duplicated.
        const kept = existing.find((row) => row.name === promotion.name);
        const id = kept?._id ?? (yield* Effect.promise(() =>
          ctx.db.insert("promotions", {
            orgId,
            name: promotion.name,
            discount: promotion.discount,
            globalDiscountApplies: promotion.globalDiscountApplies === false ? false : undefined,
          }),
        ));
        promotionIds.set(promotion.name, id);
      }
      const catalogVersion = yield* bumpCatalogVersion(ctx, orgId);
      for (const { barcode, stockQuantity, promotion, ...fields } of DEMO_PRODUCTS) {
        // A demo code removed earlier is revived rather than duplicated.
        const removed = yield* Effect.promise(() => productRowForBarcode(ctx, orgId, barcode));
        const promotionId = promotion === undefined ? undefined : promotionIds.get(promotion);
        yield* Effect.promise(() =>
          createProduct(ctx, orgId, barcode, { ...fields, promotionId }, stockQuantity, removed, catalogVersion),
        );
      }
      return DEMO_PRODUCTS.length;
    }),
});

/* -------------------------------------------------------------------------
 * Migration of the legacy weight. `weightGrams` is the field `netContent`
 * replaced; a row only moved over when it was saved through the catalog
 * form, so the ones nobody touched since still carry it.
 * ------------------------------------------------------------------------- */

/**
 * One-off conversion of the legacy weight, one page of the catalog per call
 * so a 17k catalog stays under the per-mutation limits; the browser loops
 * on `continueCursor` until `isDone` (see the catalog page). Removed
 * products are converted too, so no row is left with the field. A converted
 * row reads exactly as before (netContentOf already took the weight as
 * grams), so neither the label stamp nor the catalog version changes. A row
 * without the field is left alone, so a second run finds nothing to
 * convert. Idempotent. Once every catalog went through it, `weightGrams`
 * can leave the schema together with its readers (see
 * src/lib/net-content.ts).
 */
export const migrateLegacyWeights = mutation({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const page = await ctx.db
      .query("products")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .paginate(args.paginationOpts);
    let converted = 0;
    for (const product of page.page) {
      if (product.weightGrams === undefined) continue;
      const netContent = { quantity: product.weightGrams, unit: "g" as const };
      if (product.netContent === undefined && isValidNetContent(netContent)) {
        await ctx.db.patch(product._id, { netContent, weightGrams: undefined });
        converted++;
      } else {
        // The row already has a net content (it wins, as in netContentOf),
        // or the weight is not a quantity a save would accept.
        await ctx.db.patch(product._id, { weightGrams: undefined });
      }
    }
    return {
      converted,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});
