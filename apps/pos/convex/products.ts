import {
  assertValidProductDiscount,
  DEFAULT_IVA_RATE_ID,
  isValidIvaRateId,
} from "@arca-sdk/core/invoice";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { requireUserId } from "./auth";
import { productDiscountValidator } from "./schema";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { Infer } from "convex/values";

export async function productForBarcode(ctx: QueryCtx, userId: string, barcode: string) {
  return await ctx.db
    .query("products")
    .withIndex("by_user_barcode", (q) =>
      q.eq("userId", userId).eq("barcode", barcode),
    )
    .unique();
}

/**
 * The calling user's catalog, one page at a time in creation order. A
 * migrated catalog holds tens of thousands of products, more than a single
 * query result may return, so nothing loads the whole list anymore: the POS
 * looks barcodes up one by one and the catalog page pages and searches.
 */
export const listProducts = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("products")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .paginate(args.paginationOpts);
  },
});

/**
 * The compact projection the register's name search runs over: id, barcode,
 * name and price of every product, one page at a time. The register loads
 * the pages once (one-shot queries, not subscriptions), builds the
 * typo-tolerant index in memory and reloads it when catalogVersion changes;
 * picking a hit still prices the line through productsByBarcodes. About 75
 * bytes per product, so a 17k catalog is roughly 1.3 MB once.
 */
export const searchEntries = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const page = await ctx.db
      .query("products")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page.map((product) => ({
        _id: product._id,
        barcode: product.barcode,
        name: product.name,
        unitPriceCents: product.unitPriceCents,
      })),
    };
  },
});

/** Changes whenever searchEntries would (see catalogVersions in the schema). */
export const catalogVersion = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db
      .query("catalogVersions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    return row?.version ?? 0;
  },
});

/** Call after any change to a name, barcode or price (not stock). */
async function bumpCatalogVersion(ctx: MutationCtx, userId: string) {
  const row = await ctx.db
    .query("catalogVersions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  if (row) {
    await ctx.db.patch(row._id, { version: row.version + 1 });
  } else {
    await ctx.db.insert("catalogVersions", { userId, version: 1 });
  }
}

/** Whether the calling user has any product at all (for the empty states). */
export const hasProducts = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const first = await ctx.db
      .query("products")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    return first !== null;
  },
});

/** The product with this exact barcode, or null: the scan-time lookup. */
export const productByBarcode = query({
  args: { barcode: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const barcode = args.barcode.trim();
    if (barcode === "") return null;
    return await productForBarcode(ctx, userId, barcode);
  },
});

/**
 * The products behind a ticket's barcodes, for pricing on the server. A
 * code that is not in the catalog is simply absent from the result.
 */
export const productsByBarcodes = query({
  args: { barcodes: v.array(v.string()) },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const found = await Promise.all(
      [...new Set(args.barcodes)].map((barcode) =>
        productForBarcode(ctx, userId, barcode),
      ),
    );
    return found.filter((product) => product !== null);
  },
});

/** Most results a catalog search returns; refine the term to see the rest. */
const SEARCH_LIMIT = 50;

/**
 * Catalog search for the catalog page. A term made only of digits is
 * treated as the start of a barcode (index range on by_user_barcode); any
 * other term is a full-text search on the name, where the last word may be
 * a prefix ("garrap" finds GARRAPINADAS).
 */
export const searchProducts = query({
  args: { term: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const term = args.term.trim();
    if (term === "") return [];
    if (/^\d+$/.test(term)) {
      return await ctx.db
        .query("products")
        .withIndex("by_user_barcode", (q) =>
          q.eq("userId", userId).gte("barcode", term).lt("barcode", `${term}\uffff`),
        )
        .take(SEARCH_LIMIT);
    }
    return await ctx.db
      .query("products")
      .withSearchIndex("search_name", (q) =>
        q.search("name", term).eq("userId", userId),
      )
      .take(SEARCH_LIMIT);
  },
});

/** Trims and validates the fields every product write shares. */
function validateProductFields(args: {
  barcode: string;
  name: string;
  unitPriceCents: number;
  ivaRateId?: number;
}) {
  const barcode = args.barcode.trim();
  const name = args.name.trim();
  if (barcode === "") throw new Error("El código de barras es obligatorio.");
  if (name === "") throw new Error("El nombre es obligatorio.");
  if (!Number.isInteger(args.unitPriceCents) || args.unitPriceCents <= 0) {
    throw new Error("El precio debe ser mayor a cero.");
  }
  const ivaRateId = args.ivaRateId ?? DEFAULT_IVA_RATE_ID;
  if (!isValidIvaRateId(ivaRateId)) {
    throw new Error("Alícuota de IVA inválida.");
  }
  return { barcode, name, ivaRateId };
}

/**
 * Creates or updates the product with the given barcode. The barcode is the
 * natural key within a user's catalog, so saving an existing code edits that
 * product instead of duplicating it.
 */
export const upsertProduct = mutation({
  args: {
    barcode: v.string(),
    name: v.string(),
    unitPriceCents: v.number(),
    ivaRateId: v.optional(v.number()),
    /** Net weight in whole grams; absent (or omitted on update) clears it. */
    weightGrams: v.optional(v.number()),
    discount: v.optional(productDiscountValidator),
    globalDiscountApplies: v.optional(v.boolean()),
    /**
     * On create: the opening count (absent → stock not tracked). On update:
     * an explicit correction to the counted total, `null` to stop tracking,
     * or absent to leave stock alone — routine edits (price, discount) must
     * not rewrite a count that concurrent sales may have moved. Day-to-day
     * additions go through stock.receiveStock as deltas instead.
     */
    stockQuantity: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);

    const { barcode, name, ivaRateId } = validateProductFields(args);
    assertValidProductDiscount(args.discount, args.unitPriceCents);
    if (
      args.weightGrams !== undefined &&
      (!Number.isInteger(args.weightGrams) || args.weightGrams <= 0)
    ) {
      throw new Error("El peso debe ser un número entero de gramos mayor a cero.");
    }
    if (
      typeof args.stockQuantity === "number" &&
      !Number.isInteger(args.stockQuantity)
    ) {
      throw new Error("El stock debe ser un número entero.");
    }

    const fields = {
      name,
      unitPriceCents: args.unitPriceCents,
      ivaRateId,
      // Undefined deletes on patch, so saving without a weight or a discount
      // clears it; the opt-out flag is only stored when false (absent means
      // "applies").
      weightGrams: args.weightGrams,
      discount: args.discount,
      globalDiscountApplies:
        args.globalDiscountApplies === false ? false : undefined,
    };

    const existing = await productForBarcode(ctx, userId, barcode);
    await bumpCatalogVersion(ctx, userId);
    if (existing) {
      await ctx.db.patch(existing._id, fields);
      await correctStock(ctx, existing, args.stockQuantity);
      return existing._id;
    }
    const productId = await ctx.db.insert("products", {
      userId,
      barcode,
      ...fields,
      stockQuantity: args.stockQuantity ?? undefined,
    });
    if (typeof args.stockQuantity === "number") {
      await ctx.db.insert("stockMovements", {
        userId,
        productId,
        delta: args.stockQuantity,
        reason: "initial",
      });
    }
    return productId;
  },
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
    userId: product.userId,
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
 * price and IVA rate overwritten but keeps its discount and its stock (the
 * count in the POS is the live one); a new barcode is created with the
 * imported count as its opening stock. Re-running an import is therefore
 * safe: it converges instead of duplicating.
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
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    if (args.products.length > IMPORT_BATCH_LIMIT) {
      throw new Error(
        `Cada lote admite hasta ${IMPORT_BATCH_LIMIT} productos.`,
      );
    }

    let created = 0;
    let updated = 0;
    const seen = new Set<string>();
    for (const item of args.products) {
      const { barcode, name, ivaRateId } = validateProductFields(item);
      if (seen.has(barcode)) {
        throw new Error(`Código de barras repetido en el lote: ${barcode}.`);
      }
      seen.add(barcode);
      if (
        item.stockQuantity !== undefined &&
        !Number.isInteger(item.stockQuantity)
      ) {
        throw new Error(`El stock de ${barcode} debe ser un número entero.`);
      }

      const existing = await productForBarcode(ctx, userId, barcode);
      if (existing) {
        await ctx.db.patch(existing._id, {
          name,
          unitPriceCents: item.unitPriceCents,
          ivaRateId,
        });
        updated++;
        continue;
      }
      const productId = await ctx.db.insert("products", {
        userId,
        barcode,
        name,
        unitPriceCents: item.unitPriceCents,
        ivaRateId,
        stockQuantity: item.stockQuantity,
      });
      if (item.stockQuantity !== undefined) {
        await ctx.db.insert("stockMovements", {
          userId,
          productId,
          delta: item.stockQuantity,
          reason: "initial",
        });
      }
      created++;
    }
    if (created + updated > 0) await bumpCatalogVersion(ctx, userId);
    return { created, updated };
  },
});

export const removeProduct = mutation({
  args: { id: v.id("products") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const product = await ctx.db.get(args.id);
    if (!product || product.userId !== userId) {
      throw new Error("Producto inexistente.");
    }
    await ctx.db.delete(args.id);
    await bumpCatalogVersion(ctx, userId);
  },
});

/** ivaRateId: 3 = 0%, 4 = 10,5%, 5 = 21% — illustrative rates for the demo. */
const DEMO_PRODUCTS: {
  barcode: string;
  name: string;
  unitPriceCents: number;
  ivaRateId: number;
  weightGrams?: number;
  discount?: Infer<typeof productDiscountValidator>;
  globalDiscountApplies?: boolean;
  stockQuantity?: number;
}[] = [
  { barcode: "1234", name: "Leche entera 1L", unitPriceCents: 185_000, ivaRateId: 3, stockQuantity: 36 },
  { barcode: "5678", name: "Pan lactal 460g", unitPriceCents: 299_000, ivaRateId: 4, weightGrams: 460, stockQuantity: 12 },
  { barcode: "7790001000101", name: "Yerba mate 1kg", unitPriceCents: 845_000, ivaRateId: 4, weightGrams: 1000 },
  { barcode: "7790001000102", name: "Azúcar 1kg", unitPriceCents: 162_000, ivaRateId: 4, weightGrams: 1000 },
  { barcode: "7790001000103", name: "Aceite de girasol 900ml", unitPriceCents: 378_000, ivaRateId: 4 },
  { barcode: "7790001000104", name: "Arroz largo fino 1kg", unitPriceCents: 214_000, ivaRateId: 4, weightGrams: 1000 },
  { barcode: "7790001000105", name: "Fideos spaghetti 500g", unitPriceCents: 149_000, ivaRateId: 4, weightGrams: 500 },
  { barcode: "7790001000106", name: "Galletitas surtidas 300g", unitPriceCents: 265_000, ivaRateId: 5, weightGrams: 300, discount: { kind: "percent", percent: 20 } },
  { barcode: "7790001000107", name: "Gaseosa cola 2.25L", unitPriceCents: 420_000, ivaRateId: 5, discount: { kind: "nForM", buy: 2, pay: 1 }, globalDiscountApplies: false },
  { barcode: "7790001000108", name: "Queso cremoso x kg", unitPriceCents: 1_290_000, ivaRateId: 5, weightGrams: 1000 },
];

/** Fills an empty catalog with demo products so the POS can be tried immediately. */
export const seedDemoProducts = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const existing = await ctx.db
      .query("products")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (existing) {
      throw new Error("El catálogo ya tiene productos.");
    }
    for (const product of DEMO_PRODUCTS) {
      const productId = await ctx.db.insert("products", { userId, ...product });
      if (product.stockQuantity !== undefined) {
        await ctx.db.insert("stockMovements", {
          userId,
          productId,
          delta: product.stockQuantity,
          reason: "initial",
        });
      }
    }
    await bumpCatalogVersion(ctx, userId);
    return DEMO_PRODUCTS.length;
  },
});
