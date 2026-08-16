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

/** The calling user's whole catalog. Catalogs are small; the POS keeps it in memory for instant barcode lookup. */
export const listProducts = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("products")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
  },
});

/**
 * Creates or updates the product with the given barcode. The barcode is the
 * natural key within a user's catalog, so saving an existing code edits that
 * product instead of duplicating it.
 */
/** AlicIva ids the POS understands (docs §3.4). */
const VALID_IVA_RATE_IDS = [3, 4, 5, 6, 8, 9];

function validateDiscount(
  discount: Infer<typeof productDiscountValidator> | undefined,
  unitPriceCents: number,
) {
  if (!discount) return;
  if (discount.kind === "percent") {
    if (
      !Number.isInteger(discount.percent) ||
      discount.percent < 1 ||
      discount.percent > 99
    ) {
      throw new Error(
        "El porcentaje de descuento debe ser un entero entre 1 y 99.",
      );
    }
  }
  if (discount.kind === "price") {
    if (
      !Number.isInteger(discount.salePriceCents) ||
      discount.salePriceCents <= 0
    ) {
      throw new Error("El precio de oferta debe ser mayor a cero.");
    }
    if (discount.salePriceCents >= unitPriceCents) {
      throw new Error("El precio de oferta debe ser menor al precio de lista.");
    }
  }
  if (discount.kind === "nForM") {
    if (
      !Number.isInteger(discount.buy) ||
      !Number.isInteger(discount.pay) ||
      discount.buy < 2 ||
      discount.pay < 1 ||
      discount.pay >= discount.buy
    ) {
      throw new Error(
        "La promo NxM debe cobrar menos unidades de las que se llevan (ej. 2x1, 3x2).",
      );
    }
  }
}

export const upsertProduct = mutation({
  args: {
    barcode: v.string(),
    name: v.string(),
    unitPriceCents: v.number(),
    ivaRateId: v.optional(v.number()),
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

    const barcode = args.barcode.trim();
    const name = args.name.trim();
    if (barcode === "") throw new Error("El código de barras es obligatorio.");
    if (name === "") throw new Error("El nombre es obligatorio.");
    if (!Number.isInteger(args.unitPriceCents) || args.unitPriceCents <= 0) {
      throw new Error("El precio debe ser mayor a cero.");
    }
    const ivaRateId = args.ivaRateId ?? 5;
    if (!VALID_IVA_RATE_IDS.includes(ivaRateId)) {
      throw new Error("Alícuota de IVA inválida.");
    }
    validateDiscount(args.discount, args.unitPriceCents);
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
      // Undefined deletes on patch, so saving without a discount clears it;
      // the opt-out flag is only stored when false (absent means "applies").
      discount: args.discount,
      globalDiscountApplies:
        args.globalDiscountApplies === false ? false : undefined,
    };

    const existing = await productForBarcode(ctx, userId, barcode);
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

export const removeProduct = mutation({
  args: { id: v.id("products") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const product = await ctx.db.get(args.id);
    if (!product || product.userId !== userId) {
      throw new Error("Producto inexistente.");
    }
    await ctx.db.delete(args.id);
  },
});

/** ivaRateId: 3 = 0%, 4 = 10,5%, 5 = 21% — illustrative rates for the demo. */
const DEMO_PRODUCTS: {
  barcode: string;
  name: string;
  unitPriceCents: number;
  ivaRateId: number;
  discount?: Infer<typeof productDiscountValidator>;
  globalDiscountApplies?: boolean;
  stockQuantity?: number;
}[] = [
  { barcode: "1234", name: "Leche entera 1L", unitPriceCents: 185_000, ivaRateId: 3, stockQuantity: 36 },
  { barcode: "5678", name: "Pan lactal 460g", unitPriceCents: 299_000, ivaRateId: 4, stockQuantity: 12 },
  { barcode: "7790001000101", name: "Yerba mate 1kg", unitPriceCents: 845_000, ivaRateId: 4 },
  { barcode: "7790001000102", name: "Azúcar 1kg", unitPriceCents: 162_000, ivaRateId: 4 },
  { barcode: "7790001000103", name: "Aceite de girasol 900ml", unitPriceCents: 378_000, ivaRateId: 4 },
  { barcode: "7790001000104", name: "Arroz largo fino 1kg", unitPriceCents: 214_000, ivaRateId: 4 },
  { barcode: "7790001000105", name: "Fideos spaghetti 500g", unitPriceCents: 149_000, ivaRateId: 4 },
  { barcode: "7790001000106", name: "Galletitas surtidas 300g", unitPriceCents: 265_000, ivaRateId: 5, discount: { kind: "percent", percent: 20 } },
  { barcode: "7790001000107", name: "Gaseosa cola 2.25L", unitPriceCents: 420_000, ivaRateId: 5, discount: { kind: "nForM", buy: 2, pay: 1 }, globalDiscountApplies: false },
  { barcode: "7790001000108", name: "Queso cremoso x kg", unitPriceCents: 1_290_000, ivaRateId: 5 },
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
    return DEMO_PRODUCTS.length;
  },
});
