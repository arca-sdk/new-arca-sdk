import {
  cartTotals,
  discountedLineTotalCents,
  finalLineTotalsCents,
  refundCents,
  type ProductDiscount,
  type ReturnableLine,
} from "@arca-sdk/core/invoice";
import { isPosHost } from "./storefront-host";

/*
 * The online store's rules that the browser, the TanStack server and Convex
 * share, so the cart a buyer sees is priced exactly like the order the
 * server records.
 */

/** Shortest and longest store address (the `<slug>` in /store/<slug>). */
export const STORE_SLUG_MIN_LENGTH = 3;
export const STORE_SLUG_MAX_LENGTH = 40;

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Turns what the owner typed ("Almacén Don Pepe") into a store address
 * ("almacen-don-pepe"): lowercase, without accents, words joined by single
 * dashes and anything else dropped. The result may still be too short or
 * too long (see isValidStoreSlug).
 */
export function normalizeStoreSlug(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isValidStoreSlug(slug: string): boolean {
  return (
    slug.length >= STORE_SLUG_MIN_LENGTH &&
    slug.length <= STORE_SLUG_MAX_LENGTH &&
    SLUG_PATTERN.test(slug)
  );
}

/** Longest product description the catalog accepts, in characters. */
export const PRODUCT_DESCRIPTION_MAX_LENGTH = 2000;
/** Longest note the store shows at checkout, in characters. */
export const CHECKOUT_NOTE_MAX_LENGTH = 500;

/** Most distinct products and units per product one order may carry. */
export const MAX_ORDER_LINES = 50;
export const MAX_LINE_QUANTITY = 999;

/** What the buyer types at checkout, trimmed. */
export interface StoreBuyer {
  name: string;
  email: string;
  phone: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trims every field, so the checks and the stored order see the same text. */
export function normalizeBuyer(buyer: StoreBuyer): StoreBuyer {
  return {
    name: buyer.name.trim().replace(/\s+/g, " "),
    email: buyer.email.trim().toLowerCase(),
    phone: buyer.phone.trim(),
  };
}

/**
 * Why the checkout cannot go on with this buyer, in the words the form
 * shows, or undefined when every field is usable. Run on the normalized
 * buyer by the form and, again, by the mutation that places the order.
 */
export function buyerProblem(buyer: StoreBuyer): string | undefined {
  if (buyer.name.length < 2 || buyer.name.length > 80) {
    return "Ingresá tu nombre y apellido.";
  }
  if (buyer.email.length > 120 || !EMAIL_PATTERN.test(buyer.email)) {
    return "Ingresá un email válido.";
  }
  const digits = buyer.phone.replace(/\D/g, "");
  if (
    digits.length < 8 ||
    digits.length > 15 ||
    buyer.phone.length > 30 ||
    !/^[\d\s()+-]+$/.test(buyer.phone)
  ) {
    return "Ingresá un teléfono con código de área.";
  }
  return undefined;
}

/**
 * A product as a store cart prices it: its list price and the discount its
 * promotion gives (see withPromotion in promotions.ts). The storefront
 * queries return products in this shape.
 */
export interface StorePricedProduct {
  unitPriceCents: number;
  discount?: ProductDiscount;
  promotionId?: string;
  globalDiscountApplies?: boolean;
  promotionGlobalDiscountApplies?: boolean;
}

/**
 * The price of one unit bought alone: the sale price of a percentage or a
 * sale-price promotion, the list price otherwise (an NxM or a pack only
 * discounts when more units are bought, see storeCartTotals).
 */
export function unitSalePriceCents(product: StorePricedProduct): number {
  return discountedLineTotalCents({ ...product, quantity: 1 });
}

/**
 * Prices a store cart: every line after its promotion, with the lines of
 * one promotion pooling their units (two flavours of a 2x1 make a pair), as
 * the register prices a ticket. There is no whole-ticket discount online.
 * `lineTotalsCents` is in the order of `lines`.
 */
export function storeCartTotals<P extends StorePricedProduct>(
  lines: readonly { product: P; quantity: number }[],
): { lineTotalsCents: number[]; listCents: number; totalCents: number } {
  const discountable = lines.map(({ product, quantity }) => ({
    ...product,
    quantity,
  }));
  const totals = cartTotals(discountable);
  return {
    lineTotalsCents: finalLineTotalsCents(discountable, undefined),
    listCents: totals.listCents,
    totalCents: totals.totalCents,
  };
}

/** How many units of a product the store may still sell; null when stock is not tracked. */
export function availableUnits(stockQuantity: number | undefined, reserved = 0): number | null {
  return stockQuantity === undefined ? null : Math.max(0, stockQuantity - reserved);
}

/** Both the reservation and its online checkout end after 30 minutes. */
export const STORE_ORDER_TTL_MS = 30 * 60_000;

/**
 * The lines of a sale with the units its earlier returns left, as a
 * return asks for them (`{ line, quantity }`): what a refunded order's sale
 * still has to give back. Lines already given back in full are left out.
 */
export function linesLeftToReturn(
  items: readonly { quantity: number }[],
  returned: readonly number[],
): { line: number; quantity: number }[] {
  return items
    .map((item, line) => ({ line, quantity: item.quantity - (returned[line] ?? 0) }))
    .filter((entry) => entry.quantity > 0);
}

/**
 * What giving back everything a sale has left would refund. Zero when only
 * units that were charged nothing remain (the free ones of a promotion):
 * a devolución needs an amount, so those are not one to record.
 */
export function centsLeftToReturn(
  items: readonly ReturnableLine[],
  returned: readonly number[],
): number {
  return linesLeftToReturn(items, returned).reduce(
    (sum, entry) =>
      sum + refundCents(items[entry.line]!, returned[entry.line] ?? 0, entry.quantity),
    0,
  );
}

/** Historical requests had a short hold. Scheduled refunds hold the sale
 * until the result is known, even if a previous attempt lost its response. */
export const REFUND_REQUEST_HOLD_MS = 60_000;

export function refundInFlight(
  request: { requestedAt: number; state?: string } | undefined,
  now: number,
): boolean {
  if (!request || request.state === "failed") return false;
  return request.state !== undefined || now - request.requestedAt < REFUND_REQUEST_HOLD_MS;
}

/**
 * The timezone a paid online order counts toward in the sales rollups
 * (see localUtcOffsetMinutes for the sign): Buenos Aires, which has kept
 * UTC−3 without daylight saving since 2009. The store only sells in
 * Argentina, and nobody's register clock is around when a payment lands.
 */
export const STORE_UTC_OFFSET_MINUTES = -180;

/**
 * Where a business's product pictures live in Vercel Blob. The upload
 * route only issues tokens under it and the catalog only accepts pictures
 * from it, so a business can neither point at nor delete another's.
 */
export function productImagePathPrefix(orgId: string): string {
  return `products/${orgId}/`;
}

const BLOB_HOST_PATTERN = /^[a-z0-9]+\.public\.blob\.vercel-storage\.com$/;

/**
 * Whether a picture is one of this business's Vercel Blob uploads: an
 * HTTPS URL on a public Blob store whose path is exactly `pathname`, under
 * the business's prefix.
 */
export function isOwnProductImage(
  orgId: string,
  image: { url: string; pathname: string },
): boolean {
  let url: URL;
  try {
    url = new URL(image.url);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    BLOB_HOST_PATTERN.test(url.hostname) &&
    url.search === "" &&
    url.pathname === `/${image.pathname}` &&
    image.pathname.startsWith(productImagePathPrefix(orgId)) &&
    !image.pathname.includes("..")
  );
}

/**
 * Whether a picture was uploaded for this very product: the browser names
 * the file after the product's id (see uploadProductImage) and Blob adds a
 * random suffix (`<id>-<suffix>.webp`). Only such a file is accepted, so
 * no two products can point at one file, and replacing or removing one
 * product's picture never deletes a file another product still shows.
 */
export function isImageOfProduct(
  orgId: string,
  productId: string,
  pathname: string,
): boolean {
  const base = `${productImagePathPrefix(orgId)}${productId}`;
  return pathname.startsWith(`${base}-`) || pathname.startsWith(`${base}.`);
}

/** Whether a path is the online store's, which buyers open without a session. */
export function isStorefrontPath(pathname: string): boolean {
  return pathname === "/store" || pathname.startsWith("/store/");
}

/** The order page a buyer's link (and Mercado Pago's return) opens. */
export function orderPagePath(slug: string, orderId: string, token: string): string {
  return `/store/${slug}/order/${orderId}?token=${encodeURIComponent(token)}`;
}

/**
 * The order page's full URL on the site the buyer checked out from: under
 * /store/<slug> on the POS's hosts, at the root on the store's own domain
 * (see storefrontRewrite).
 */
export function orderPageUrl(
  origin: string,
  slug: string,
  orderId: string,
  token: string,
): string {
  const path = isPosHost(new URL(origin).hostname)
    ? orderPagePath(slug, orderId, token)
    : `/order/${orderId}?token=${encodeURIComponent(token)}`;
  return `${origin}${path}`;
}

/** Dashboard URL for this business's signed Order notifications. */
export function webhookPath(storeId: string): string {
  return `/webhooks/mercadopago?store=${encodeURIComponent(storeId)}`;
}
