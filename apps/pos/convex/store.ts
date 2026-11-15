import type { Promotion } from "@arca-sdk/core/invoice";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { requireAdminOrgId, requireOrg, requireOrgId } from "./auth";
import { returnableInvoice, returnableSale } from "./returns";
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
  centsLeftToReturn,
  refundInFlight,
} from "../src/lib/store";
import {
  isValidStoreDomain,
  normalizeStoreDomain,
} from "../src/lib/storefront-host";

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

/** The store served at a domain (normalized), open or not. */
async function storeByDomain(ctx: QueryCtx, domain: string) {
  return await ctx.db
    .query("stores")
    .withIndex("by_domain", (q) => q.eq("domain", domain))
    .unique();
}

/**
 * The store a storefront URL names: its address (`/store/<slug>`) or, on
 * its own domain, the domain itself, which the router puts where the
 * address goes (see storefrontRewrite). Addresses never contain a dot and
 * domains always do, so the two cannot be confused.
 */
export async function storeByAddress(ctx: QueryCtx, address: string) {
  const key = address.trim().toLowerCase();
  return key.includes(".")
    ? await storeByDomain(ctx, normalizeStoreDomain(key))
    : await storeBySlug(ctx, key);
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
      domain: store.domain,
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
 * secret. `domain` works the same way: absent keeps it (a settings page
 * loaded before domains existed sends none), `null` removes it. A store
 * can only be open with a token to collect payments. `mercadoPagoAccount`
 * describes a new token and only counts with one: a kept token keeps the
 * account recorded with it.
 */
export const saveStore = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    enabled: v.boolean(),
    catalog: storeCatalogValidator,
    checkoutNote: v.optional(v.string()),
    domain: v.optional(v.union(v.string(), v.null())),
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
    const domain =
      args.domain === undefined
        ? existing?.domain
        : args.domain === null
          ? undefined
          : normalizeStoreDomain(args.domain) || undefined;
    if (domain !== undefined && domain !== existing?.domain) {
      if (!isValidStoreDomain(domain)) {
        throw new ConvexError(
          "El dominio no es válido: escribilo como mitienda.com, sin https:// ni barras.",
        );
      }
      const owner = await storeByDomain(ctx, domain);
      if (owner && owner.orgId !== orgId) {
        throw new ConvexError("Ese dominio ya lo usa otra tienda.");
      }
    }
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
      domain,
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
 * What an order's sale was given back so far, outside the refund of its
 * order: whether any of it was (a devolución at the register, or a nota de
 * crédito of its factura) and, once the order's payment was refunded or
 * charged back without a devolución being recorded (see
 * storeServer.giveBackOrder), what the business still has to do while
 * units are left: notas de crédito for the factura, wait for the factura
 * ARCA has not answered, or record the devolución of a sale whose factura
 * never came.
 */
async function saleStanding(
  ctx: QueryCtx,
  order: Doc<"storeOrders">,
  sale: Doc<"sales"> | null,
): Promise<{
  givenBack: boolean;
  missing?: "credit_note" | "pending_invoice" | "return";
}> {
  if (!sale) return { givenBack: false };
  const refunded = order.refundedAt !== undefined && order.returnSaleId === undefined;
  if (sale.pendingInvoice !== undefined) {
    return { givenBack: false, missing: refunded ? "pending_invoice" : undefined };
  }
  const invoiced = sale.invoiceId !== undefined;
  const ticket = invoiced
    ? await returnableInvoice(ctx, order.orgId, sale.invoiceId!)
    : await returnableSale(ctx, order.orgId, sale._id);
  // A factura without its lines cannot be told apart: it still asks for its nota.
  if (!ticket) return { givenBack: false, missing: refunded && invoiced ? "credit_note" : undefined };
  const givenBack = ticket.returned.some((units) => units > 0);
  // Units that were charged nothing are not a return to record.
  const left = centsLeftToReturn(ticket.items, ticket.returned) > 0;
  return {
    givenBack,
    missing: refunded && left ? (invoiced ? "credit_note" : "return") : undefined,
  };
}

/**
 * An order as the store page lists it: who ordered, what, where the payment
 * stands and, for a paid one, where its sale stands: whether it has a
 * factura (then only a nota de crédito gives it back), what was given back
 * of it and, once its payment went back to the buyer, what was recorded.
 */
async function orderRow(ctx: QueryCtx, order: Doc<"storeOrders">) {
  const sale = order.saleId ? await ctx.db.get(order.saleId) : null;
  const saleReturn = order.returnSaleId ? await ctx.db.get(order.returnSaleId) : null;
  const standing = await saleStanding(ctx, order, sale);
  return {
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
    unmatchedPayments: order.unmatchedPayments ?? [],
    saleInvoiced:
      sale !== null && (sale.invoiceId !== undefined || sale.pendingInvoice !== undefined),
    saleGivenBack: standing.givenBack,
    refundedAt: order.refundedAt,
    saleReturn: saleReturn && {
      totalCents: saleReturn.totalCents,
      restocked: saleReturn.restocked === true,
    },
    refundMissing: standing.missing,
  };
}

/** The caller's latest online orders, for the store page. Live, so a paid order shows up at once. */
export const listOrders = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const orders = await ctx.db
      .query("storeOrders")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      .take(RECENT_ORDERS_LIMIT);
    return await Promise.all(orders.map((order) => orderRow(ctx, order)));
  },
});

/**
 * The caller's orders with a payment that did not pay them still approved
 * (see storeOrders.unmatchedPayments), however old: Mercado Pago holds
 * money the business has to look at, so the store page puts them first.
 * Oldest first and in pages, so none is left out however many there are.
 */
export const listOrdersToReview = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const page = await ctx.db
      .query("storeOrders")
      .withIndex("by_org_review", (q) => q.eq("orgId", orgId).eq("paymentToReview", true))
      .paginate(args.paginationOpts);
    return {
      ...page,
      page: await Promise.all(page.page.map((order) => orderRow(ctx, order))),
    };
  },
});

/**
 * What the TanStack server checks before it asks Mercado Pago to give a
 * payment of an online order back (see refundStorePayment): that the
 * caller is an admin, since the money leaves the business's account, and
 * that the payment is the order's and still approved, either the one that
 * paid it or an unmatched one. For the paying one it remembers whether the
 * units go back to stock, for when Mercado Pago reports the refund (see
 * storeServer.recordPayment). Returns the store whose token refunds it.
 */
export const requestRefund = mutation({
  args: {
    orderId: v.string(),
    paymentId: v.string(),
    restock: v.boolean(),
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    if (session.role !== "admin") {
      throw new ConvexError("Solo un administrador del negocio puede devolver pagos.");
    }
    const id = ctx.db.normalizeId("storeOrders", args.orderId);
    const order = id ? await ctx.db.get(id) : null;
    if (!order || order.orgId !== session.orgId) {
      throw new ConvexError("El pedido ya no existe.");
    }
    const paying =
      order.status === "paid" && order.payment?.id === args.paymentId
        ? order.payment
        : undefined;
    const payment =
      paying ?? order.unmatchedPayments?.find((entry) => entry.id === args.paymentId);
    if (!payment) throw new ConvexError("Ese pago no es de este pedido.");
    if (payment.status !== "approved") {
      throw new ConvexError("Ese pago ya no está aprobado: no queda nada para devolver.");
    }
    if (paying) {
      const held = order.refundRequest;
      if (
        held?.paymentId === payment.id &&
        held.requestedBy !== session.userId &&
        refundInFlight(held, Date.now())
      ) {
        // Their choice about the stock would be swapped for this one.
        throw new ConvexError(
          "Otra persona está devolviendo este pago. Esperá un momento y fijate cómo quedó.",
        );
      }
      const sale = order.saleId ? await ctx.db.get(order.saleId) : null;
      if ((await saleStanding(ctx, order, sale)).givenBack) {
        // A full refund would pay back again what the register already did.
        throw new ConvexError(
          "Parte de la venta ya se devolvió desde Comprobantes. Devolvé lo que falte desde Mercado Pago.",
        );
      }
      await ctx.db.patch(order._id, {
        refundRequest: {
          paymentId: payment.id,
          operationId: args.operationId,
          restock: args.restock,
          requestedAt: Date.now(),
          requestedBy: session.userId,
        },
      });
    }
    return { storeId: order.storeId };
  },
});

/**
 * Forgets the refund an admin asked for when Mercado Pago refused it, so
 * its choice about the stock is not applied to a later refund made from
 * Mercado Pago (see refundStorePayment). Only the attempt that asked for
 * it drops it: a newer attempt's request is not this one's to forget.
 */
export const dropRefundRequest = mutation({
  args: { orderId: v.string(), operationId: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireAdminOrgId(ctx);
    const id = ctx.db.normalizeId("storeOrders", args.orderId);
    const order = id ? await ctx.db.get(id) : null;
    if (order?.orgId === orgId && order.refundRequest?.operationId === args.operationId) {
      await ctx.db.patch(order._id, { refundRequest: undefined });
    }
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
