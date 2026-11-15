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
export function availableUnits(stockQuantity: number | undefined): number | null {
  return stockQuantity === undefined ? null : Math.max(0, stockQuantity);
}

/** How long an unpaid order waits for its payment before it expires. */
export const STORE_ORDER_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * A payment of an order as stored (storePaymentValidator): what Mercado
 * Pago's API said about it, with `status` in Mercado Pago's words.
 */
export interface StorePayment {
  id: string;
  status: string;
  statusDetail?: string;
  amountCents: number;
  currency: string;
  /** What was given back of it so far; absent → nothing. */
  refundedCents?: number;
}

/** Whether a payment settles an order: approved, in pesos, for exactly its total. */
export function paysOrder(payment: StorePayment, totalCents: number): boolean {
  return (
    payment.status === "approved" &&
    payment.currency === "ARS" &&
    payment.amountCents === totalCents
  );
}

/** What an order holds of its payments (see storeOrders in convex/schema.ts). */
export interface OrderPayments {
  status: "pending" | "paid" | "expired";
  totalCents: number;
  payment?: StorePayment;
  unmatchedPayments?: StorePayment[];
}

/** Whether a payment's money went back to the buyer: refunded, or taken back by a chargeback. */
export function moneyReturned(status: string): boolean {
  return status === "refunded" || status === "charged_back";
}

const WAITING_STATUSES = new Set(["pending", "in_process", "authorized"]);

/**
 * Whether `next` is an older state of the payment `previous` already
 * recorded: two reads of Mercado Pago's API that committed out of order.
 * A refund or chargeback is final for the store, an approved payment does
 * not go back to waiting, and what was given back of it never shrinks (a
 * partial refund leaves it approved), so such a report is dropped.
 */
function isStaleState(previous: StorePayment | undefined, next: StorePayment): boolean {
  if (!previous || previous.id !== next.id) return false;
  if (moneyReturned(previous.status)) return !moneyReturned(next.status);
  // A refund or chargeback may be reported without its amount.
  if (moneyReturned(next.status)) return false;
  if ((next.refundedCents ?? 0) < (previous.refundedCents ?? 0)) return true;
  return previous.status === "approved" && WAITING_STATUSES.has(next.status);
}

/**
 * What a payment Mercado Pago reports does to an order: "pay" when it
 * settles the order, "patch" with the fields to store, "ignore" when there
 * is nothing worth keeping.
 *
 * An approved payment that does not pay the order (a second one once it is
 * paid, or one for another amount) goes to `unmatchedPayments`, so the
 * business sees money it has to give back; later states of a payment
 * already there replace it. One reported already refunded or charged back
 * goes there too, so that its approval, if read earlier and saved later,
 * is recognized as older. While the order is unpaid, `payment` follows
 * the latest attempt, for the order pages; once paid, it stays the payment
 * that paid, and only its own later states (a refund) replace it. A
 * state older than the one recorded is ignored (see isStaleState).
 */
export function paymentUpdate(
  order: OrderPayments,
  payment: StorePayment,
):
  | { kind: "pay" }
  | { kind: "patch"; payment?: StorePayment; unmatchedPayments?: StorePayment[] }
  | { kind: "ignore" } {
  const unmatched = order.unmatchedPayments ?? [];
  const index = unmatched.findIndex((entry) => entry.id === payment.id);
  const recorded = index !== -1 ? unmatched[index] : order.payment;
  if (isStaleState(recorded, payment)) return { kind: "ignore" };
  if (index !== -1) {
    return {
      kind: "patch",
      unmatchedPayments: unmatched.map((entry, at) => (at === index ? payment : entry)),
      ...(order.payment?.id === payment.id ? { payment } : {}),
    };
  }
  const tookMoney = payment.status === "approved" || moneyReturned(payment.status);
  if (order.status === "paid") {
    if (order.payment?.id === payment.id) return { kind: "patch", payment };
    if (tookMoney) return { kind: "patch", unmatchedPayments: [...unmatched, payment] };
    // Another attempt that took no money.
    return { kind: "ignore" };
  }
  if (paysOrder(payment, order.totalCents)) return { kind: "pay" };
  if (tookMoney) {
    return { kind: "patch", payment, unmatchedPayments: [...unmatched, payment] };
  }
  return { kind: "patch", payment };
}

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

/**
 * How long a refund asked for from the store page holds its order: longer
 * than the server takes to ask Mercado Pago and read the payment back.
 */
export const REFUND_REQUEST_HOLD_MS = 60_000;

/**
 * Whether a refund asked for from the store page may still be on its way
 * to Mercado Pago. Meanwhile another admin's refund of the same payment
 * and a return of the order's sale wait: either would act on what the
 * refund is about to change.
 */
export function refundInFlight(
  request: { requestedAt: number } | undefined,
  now: number,
): boolean {
  return request !== undefined && now - request.requestedAt < REFUND_REQUEST_HOLD_MS;
}

/** Whether one of an order's unmatched payments still holds the buyer's money. */
export function hasPaymentToReview(
  unmatchedPayments: readonly StorePayment[] | undefined,
): boolean {
  return unmatchedPayments?.some((payment) => payment.status === "approved") ?? false;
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

/**
 * The webhook Mercado Pago notifies a store's payments to. `source_news`
 * asks for the signed Webhooks format only, not the legacy IPN one, which
 * carries no x-signature and is refused once the store has a webhook
 * secret.
 */
export function webhookPath(storeId: string): string {
  return `/api/mercadopago/webhook?store=${encodeURIComponent(storeId)}&source_news=webhooks`;
}
