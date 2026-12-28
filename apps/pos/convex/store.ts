import type { Promotion } from "@arca-sdk/core/invoice";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { requireAdminOrgId, requireOrg, requireOrgId } from "./auth";
import { returnableInvoice, returnableSale } from "./returns";
import { internal } from "./_generated/api";
import { mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import {
  encryptedValidator,
  productImageValidator,
  storeCatalogValidator,
  storeMercadoPagoAccountValidator,
} from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { netContentOf } from "../src/lib/net-content";
import { withPromotion } from "../src/lib/promotions";
import {
  availableUnits,
  CHECKOUT_NOTE_MAX_LENGTH,
  isImageOfProduct,
  isOwnProductImage,
  isValidStoreSlug,
  centsLeftToReturn,
  orderPageUrl,
  STORE_ORDER_TTL_MS,
  webhookPath,
} from "../src/lib/store";
import {
  canPay,
  paymentFlags,
  orderState,
  payingCheckout,
  refundable,
  unmatchedCheckouts,
} from "../src/lib/store-payments";
import { isValidStoreDomain, normalizeStoreDomain } from "../src/lib/storefront-host";

declare const process: { env: Record<string, string | undefined> };

/** Old Preferences credentials must be re-entered for Orders. */
export function paymentsReady(store: Doc<"stores">) {
  return (
    !!store.mercadoPagoAccount?.id &&
    !!store.mercadoPagoAccessToken &&
    !!store.mercadoPagoWebhookSecret &&
    !!process.env.STORE_SERVER_SECRET
  );
}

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
export function storefrontProduct(product: Doc<"products">, promotions: readonly Promotion[]) {
  const priced = withPromotion(product, promotions);
  return {
    _id: product._id,
    name: product.name,
    unitPriceCents: product.unitPriceCents,
    discount: priced.discount,
    promotionId: priced.promotionId,
    imageUrl: product.image?.url,
    netContent: netContentOf(product),
    available: availableUnits(product.stockQuantity, product.storeReserved),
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
      enabled: store.enabled && paymentsReady(store),
      catalog: store.catalog,
      checkoutNote: store.checkoutNote,
      hasMercadoPago: !!store.mercadoPagoAccount?.id && !!store.mercadoPagoAccessToken,
      mercadoPagoAccount: store.mercadoPagoAccount?.id ? store.mercadoPagoAccount : undefined,
      hasWebhookSecret: !!store.mercadoPagoWebhookSecret && !needsNewCredentials(store),
      webhookUrl: process.env.CONVEX_SITE_URL
        ? process.env.CONVEX_SITE_URL + webhookPath(store._id)
        : undefined,
    };
  },
});

function needsNewCredentials(store: Doc<"stores">) {
  return (
    (!!store.mercadoPagoAccessToken || !!store.mercadoPagoWebhookSecret) &&
    !store.mercadoPagoAccount?.id
  );
}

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
    const previous = existing && !needsNewCredentials(existing) ? existing : undefined;
    const accessToken = args.mercadoPagoAccessToken ?? previous?.mercadoPagoAccessToken;
    const mercadoPagoAccount = args.mercadoPagoAccessToken
      ? args.mercadoPagoAccount
      : previous?.mercadoPagoAccount;
    const changingAccount =
      previous?.mercadoPagoAccount?.id &&
      previous.mercadoPagoAccount.id !== mercadoPagoAccount?.id;
    const webhookSecret =
      args.mercadoPagoWebhookSecret === undefined
        ? changingAccount
          ? undefined
          : previous?.mercadoPagoWebhookSecret
        : (args.mercadoPagoWebhookSecret ?? undefined);
    if (webhookSecret && !mercadoPagoAccount?.id) {
      throw new ConvexError("Cargá el access token junto con la clave de webhooks.");
    }
    if (args.enabled && (!accessToken || !mercadoPagoAccount?.id || !webhookSecret)) {
      throw new ConvexError(
        "Para abrir la tienda, cargá el access token y la clave secreta del webhook de Mercado Pago.",
      );
    }
    if (args.enabled && !process.env.STORE_SERVER_SECRET) {
      throw new ConvexError("Falta configurar STORE_SERVER_SECRET en Convex.");
    }
    if (
      previous &&
      (changingAccount || (previous.mercadoPagoWebhookSecret && !webhookSecret))
    ) {
      const active = await ctx.db
        .query("storeOrders")
        .withIndex("by_store_active", (q) =>
          q.eq("storeId", previous._id).eq("accountInUse", true),
        )
        .first();
      if (active) {
        throw new ConvexError(
          "Hay pedidos pendientes, cobros para revisar o devoluciones en curso. Resolvelos antes de cambiar de cuenta.",
        );
      }
    }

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
  if (!ticket)
    return { givenBack: false, missing: refunded && invoiced ? "credit_note" : undefined };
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
  const state = orderState(order);
  const payable =
    !!order.checkouts && canPay(state) && order.createdAt + STORE_ORDER_TTL_MS > Date.now();
  const store = await ctx.db.get(order.storeId);
  const sameAccount =
    !!order.collectorId && order.collectorId === store?.mercadoPagoAccount?.id;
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
    state,
    payment: order.checkouts ? payingCheckout(order) : order.payment,
    paidAt: order.paidAt,
    offlinePayment: order.offlinePayment,
    pickedUpAt: order.pickedUpAt,
    unmatchedPayments: order.checkouts
      ? unmatchedCheckouts(order)
      : (order.unmatchedPayments ?? []),
    refund: order.checkouts &&
      order.refundRequest && {
        paymentId: order.refundRequest.paymentId,
        state: order.refundRequest.state,
      },
    canClose: payable && sameAccount,
    canPickUp: !!order.checkouts && state === "paid",
    canRefresh: sameAccount && !!order.checkouts?.length,
    otherAccount: !sameAccount && !!order.checkouts?.length,
    paymentLink:
      payable && sameAccount && store?.enabled && order.origin
        ? orderPageUrl(order.origin, store.slug, order._id, order.accessToken)
        : undefined,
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

/** All orders stay reachable, including older ones needing pickup or a refund. */
export const listOrders = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const page = await ctx.db
      .query("storeOrders")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      .paginate(args.paginationOpts);
    return { ...page, page: await Promise.all(page.page.map((order) => orderRow(ctx, order))) };
  },
});

/** Review every unresolved charge, however old. */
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

async function queueRefund(
  ctx: MutationCtx,
  orderId: Id<"storeOrders">,
  { operationId, requestedAt }: { operationId: string; requestedAt: number },
) {
  await ctx.scheduler.runAfter(0, internal.storePayments.sendRefund, {
    orderId,
    operationId,
    attempt: 0,
  });
  // A scheduled action may terminate before persisting its next retry.
  await ctx.scheduler.runAfter(45 * 60_000, internal.storeServer.checkRefund, {
    orderId,
    operationId,
    requestedAt,
  });
}

/** A request and its first scheduled attempt commit together, even if the tab closes. */
export const requestRefund = mutation({
  args: {
    orderId: v.id("storeOrders"),
    paymentId: v.string(),
    restock: v.boolean(),
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    if (session.role !== "admin") {
      throw new ConvexError("Solo un administrador del negocio puede devolver pagos.");
    }
    const order = await ctx.db.get(args.orderId);
    if (!order || order.orgId !== session.orgId)
      throw new ConvexError("El pedido ya no existe.");
    const store = await ctx.db.get(order.storeId);
    if (!order.collectorId || order.collectorId !== store?.mercadoPagoAccount?.id) {
      throw new ConvexError("Este pedido se cobró con otra cuenta de Mercado Pago.");
    }
    const held = order.refundRequest;
    if (held && held.state !== "failed") {
      if (held.paymentId === args.paymentId && held.operationId === args.operationId) return;
      throw new ConvexError(
        "Ya hay una devolución en curso. Consultá el pago antes de volver a intentar.",
      );
    }
    if (!/^[a-f0-9-]{36}$/i.test(args.operationId)) throw new ConvexError("Intento inválido.");
    const payment = order.checkouts?.find((entry) => entry.id === args.paymentId);
    if (!payment || !refundable(payment)) {
      throw new ConvexError(
        "Ese cobro no admite una devolución total. Revisalo en Mercado Pago.",
      );
    }
    const paying = order.paidCheckoutId === payment.id;
    const sale = paying && order.saleId ? await ctx.db.get(order.saleId) : null;
    if (sale && (await saleStanding(ctx, order, sale)).givenBack) {
      throw new ConvexError(
        "Parte de la venta ya se devolvió desde Comprobantes. Devolvé lo que falte desde Mercado Pago.",
      );
    }
    const refundRequest = {
      paymentId: payment.id,
      operationId: args.operationId,
      restock: !!sale && !sale.invoiceId && !sale.pendingInvoice && args.restock,
      requestedAt: Date.now(),
      requestedBy: session.userId,
      state: "queued" as const,
    };
    await ctx.db.patch(order._id, {
      refundRequest,
      ...paymentFlags({ ...order, refundRequest }),
    });
    await queueRefund(ctx, order._id, refundRequest);
  },
});

/**
 * A lost refund response never authorizes a new refund or a different stock
 * decision. Resume the same request. A known acceptance is read-only.
 */
export const resumeRefund = mutation({
  args: { orderId: v.id("storeOrders") },
  handler: async (ctx, { orderId }) => {
    const orgId = await requireAdminOrgId(ctx);
    const order = await ctx.db.get(orderId);
    const request = order?.refundRequest;
    if (
      !order?.checkouts ||
      order.orgId !== orgId ||
      !request ||
      request.state !== "uncertain"
    ) {
      throw new ConvexError("No hay una devolución pendiente de confirmar.");
    }
    const refundRequest = {
      ...request,
      requestedAt: Date.now(),
      state: request.submitted ? ("submitted" as const) : ("queued" as const),
    };
    await ctx.db.patch(orderId, {
      refundRequest,
      ...paymentFlags({ ...order, refundRequest }),
    });
    await queueRefund(ctx, orderId, refundRequest);
  },
});

/** A member can hand over a paid order only while the payment still stands. */
export const setPickedUp = mutation({
  args: { orderId: v.id("storeOrders"), pickedUp: v.boolean() },
  handler: async (ctx, { orderId, pickedUp }) => {
    const orgId = await requireOrgId(ctx);
    const order = await ctx.db.get(orderId);
    if (!order?.checkouts || order.orgId !== orgId || orderState(order) !== "paid") {
      throw new ConvexError("El pedido no está pagado.");
    }
    await ctx.db.patch(orderId, {
      pickedUpAt: pickedUp ? (order.pickedUpAt ?? Date.now()) : undefined,
    });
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
