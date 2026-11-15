import type { Promotion } from "@arca-sdk/core/invoice";
import { ConvexError, v } from "convex/values";
import { requireAdminOrgId, requireOrgId } from "./auth";
import { mutation, query, type QueryCtx } from "./_generated/server";
import {
  encryptedValidator,
  productImageValidator,
  storeCatalogValidator,
  storeMercadoPagoAccountValidator,
} from "./schema";
import type { Doc } from "./_generated/dataModel";
import { netContentOf } from "../src/lib/net-content";
import { withPromotion } from "../src/lib/promotions";
import {
  availableUnits,
  CHECKOUT_NOTE_MAX_LENGTH,
  isImageOfProduct,
  isOwnProductImage,
  isValidStoreSlug,
} from "../src/lib/store";

/*
 * The online store as its business manages it: the store's settings, the
 * orders it took and the product pictures. What the owner can fix is
 * thrown as a ConvexError, whose message survives production (a plain
 * error reaches the page as "Server Error"); see sellerFacing in
 * src/server/store.ts. The storefront buyers browse
 * is in storefront.ts; what only the TanStack server may do (place an
 * order, record a payment) is in storeServer.ts.
 */

/** The business's store, if it opened one. */
export async function storeForOrg(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("stores")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/** The store under an address, open or not. */
export async function storeBySlug(ctx: QueryCtx, slug: string) {
  return await ctx.db
    .query("stores")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
}

/**
 * Whether the store lists the product: the business's, on sale, with a
 * price of its own (a scale article is only priced by its label) and, when
 * the store lists only published products, published.
 */
export function isListed(store: Doc<"stores">, product: Doc<"products">) {
  return (
    product.orgId === store.orgId &&
    product.deletedAt === undefined &&
    product.unitPriceCents > 0 &&
    (store.catalog === "all" || product.storePublished === true)
  );
}

/**
 * A product as the storefront shows it: no barcode, cost or stock ledger,
 * only what a buyer sees, with the discount its promotion gives today.
 * `available` is null when the business does not track its stock.
 */
export function storefrontProduct(
  product: Doc<"products">,
  promotions: readonly Promotion[],
) {
  const priced = withPromotion(product, promotions);
  return {
    _id: product._id,
    name: product.name,
    unitPriceCents: product.unitPriceCents,
    discount: priced.discount,
    promotionId: priced.promotionId,
    imageUrl: product.image?.url,
    netContent: netContentOf(product),
    available: availableUnits(product.stockQuantity),
  };
}

export type StorefrontProduct = ReturnType<typeof storefrontProduct>;

/**
 * The caller's store as the settings page edits it: the Mercado Pago
 * secrets only as whether they are set, plus whose account the token
 * collects into. Null before the store is created.
 */
export const getStore = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const store = await storeForOrg(ctx, orgId);
    if (!store) return null;
    return {
      _id: store._id,
      slug: store.slug,
      name: store.name,
      enabled: store.enabled,
      catalog: store.catalog,
      checkoutNote: store.checkoutNote,
      hasMercadoPago: store.mercadoPagoAccessToken !== undefined,
      mercadoPagoAccount: store.mercadoPagoAccount,
      hasWebhookSecret: store.mercadoPagoWebhookSecret !== undefined,
    };
  },
});

/**
 * Creates or updates the caller's store. Admins only: the Mercado Pago
 * token decides whose account the store's sales are paid into. The
 * secrets come encrypted by the TanStack server (see saveStoreSettings);
 * an absent one keeps what is stored, and `null` clears the webhook
 * secret. A store can only be open with a token to collect payments.
 * `mercadoPagoAccount` describes a new token and only counts with one: a
 * kept token keeps the account recorded with it.
 */
export const saveStore = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    enabled: v.boolean(),
    catalog: storeCatalogValidator,
    checkoutNote: v.optional(v.string()),
    mercadoPagoAccessToken: v.optional(encryptedValidator),
    mercadoPagoAccount: v.optional(storeMercadoPagoAccountValidator),
    mercadoPagoWebhookSecret: v.optional(v.union(encryptedValidator, v.null())),
  },
  handler: async (ctx, args) => {
    const orgId = await requireAdminOrgId(ctx);
    const slug = args.slug.trim();
    const name = args.name.trim();
    const checkoutNote = args.checkoutNote?.trim() || undefined;
    if (!isValidStoreSlug(slug)) {
      throw new ConvexError(
        "La dirección lleva de 3 a 40 letras minúsculas, números o guiones.",
      );
    }
    if (name.length < 2 || name.length > 60) {
      throw new ConvexError("El nombre de la tienda lleva de 2 a 60 caracteres.");
    }
    if (checkoutNote !== undefined && checkoutNote.length > CHECKOUT_NOTE_MAX_LENGTH) {
      throw new ConvexError(
        `El texto para el comprador admite hasta ${CHECKOUT_NOTE_MAX_LENGTH} caracteres.`,
      );
    }
    const taken = await storeBySlug(ctx, slug);
    if (taken && taken.orgId !== orgId) {
      throw new ConvexError("Esa dirección ya la usa otra tienda. Probá con otra.");
    }

    const existing = await storeForOrg(ctx, orgId);
    const accessToken =
      args.mercadoPagoAccessToken ?? existing?.mercadoPagoAccessToken;
    if (args.enabled && accessToken === undefined) {
      throw new ConvexError(
        "Cargá el access token de Mercado Pago para abrir la tienda: sin él no puede cobrar.",
      );
    }
    const mercadoPagoAccount =
      args.mercadoPagoAccessToken !== undefined
        ? args.mercadoPagoAccount
        : existing?.mercadoPagoAccount;
    const webhookSecret =
      args.mercadoPagoWebhookSecret === undefined
        ? existing?.mercadoPagoWebhookSecret
        : (args.mercadoPagoWebhookSecret ?? undefined);

    const row = {
      orgId,
      slug,
      name,
      enabled: args.enabled,
      catalog: args.catalog,
      checkoutNote,
      mercadoPagoAccessToken: accessToken,
      mercadoPagoAccount,
      mercadoPagoWebhookSecret: webhookSecret,
    };
    if (existing) {
      await ctx.db.replace(existing._id, row);
      return existing._id;
    }
    return await ctx.db.insert("stores", row);
  },
});

/** Most orders the store page lists, newest first. */
export const RECENT_ORDERS_LIMIT = 50;

/**
 * The caller's latest online orders, for the store page: who ordered, what,
 * and where the payment stands. Live, so a paid order shows up at once.
 */
export const listOrders = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const orders = await ctx.db
      .query("storeOrders")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      .take(RECENT_ORDERS_LIMIT);
    return orders.map((order) => ({
      _id: order._id,
      createdAt: order.createdAt,
      status: order.status,
      buyer: order.buyer,
      items: order.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        totalCents: item.totalCents ?? item.unitPriceCents * item.quantity,
      })),
      totalCents: order.totalCents,
      payment: order.payment,
      paidAt: order.paidAt,
    }));
  },
});

/**
 * Sets or removes a product's picture and returns the one it replaced, so
 * the TanStack server can delete that file from Vercel Blob. Any member
 * may, as with the rest of the catalog; the picture must be one of the
 * business's own uploads, made for this product (see isOwnProductImage and
 * isImageOfProduct).
 */
export const setProductImage = mutation({
  args: {
    productId: v.id("products"),
    image: v.union(productImageValidator, v.null()),
  },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const product = await ctx.db.get(args.productId);
    if (!product || product.orgId !== orgId || product.deletedAt !== undefined) {
      throw new ConvexError("El producto ya no está en el catálogo.");
    }
    if (
      args.image &&
      (!isOwnProductImage(orgId, args.image) ||
        !isImageOfProduct(orgId, product._id, args.image.pathname))
    ) {
      throw new ConvexError("La imagen no se subió para este producto.");
    }
    await ctx.db.patch(product._id, { image: args.image ?? undefined });
    return product.image ?? null;
  },
});
