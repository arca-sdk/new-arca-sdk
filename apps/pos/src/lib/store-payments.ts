/**
 * One local order can have several Mercado Pago Orders ("checkouts").
 * Only an order-level result can settle it. Splits inside one checkout are
 * one payment here. Two paid checkouts are two separate charges.
 */
export interface StorePayment {
  id: string;
  status: string;
  statusDetail?: string;
  amountCents: number;
  currency: string;
  paidCents?: number;
  refundedCents?: number;
}

export interface StoreCheckout extends StorePayment {
  updatedAt: number;
  fullChargeback?: boolean;
}

export type StoreOrderState =
  | "unpaid"
  | "rejected"
  | "processing"
  | "review"
  | "paid"
  | "refunding"
  | "refunded"
  | "charged_back"
  | "cancelled"
  | "expired";

export interface OrderPayments {
  status: "pending" | "paid" | "expired" | "cancelled";
  totalCents: number;
  checkouts?: StoreCheckout[];
  /** Read-only receipts from the old Preferences integration. */
  payment?: { status: string; refundedCents?: number };
  refundedAt?: number;
  paidCheckoutId?: string;
  offlinePayment?: "cash" | "transfer";
  refundRequest?: { paymentId: string; state?: string };
}

export function isCheckoutId(id: string): boolean {
  return /^ORD[0-9A-Z]{8,60}$/.test(id);
}

export function endedUnpaid(status: string): boolean {
  return status === "failed" || status === "canceled" || status === "expired";
}

/** Disputing one transaction is not a return of the entire sale. */
export function moneyReturned(checkout: StoreCheckout): boolean {
  return (
    checkout.status === "refunded" ||
    (checkout.status === "charged_back" && checkout.fullChargeback === true)
  );
}

export function isPartial(checkout: StorePayment): boolean {
  return checkout.statusDetail === "partially_refunded" || (checkout.refundedCents ?? 0) > 0;
}

/** A full refund is safe only on a processed checkout with no prior refund. */
export function refundable(checkout: StorePayment): boolean {
  return (
    checkout.status === "processed" &&
    !isPartial(checkout) &&
    (checkout.statusDetail === undefined || checkout.statusDetail === "accredited")
  );
}

export function paysOrder(checkout: StorePayment, totalCents: number): boolean {
  return (
    refundable(checkout) &&
    checkout.currency === "ARS" &&
    checkout.amountCents === totalCents &&
    (checkout.paidCents === undefined || checkout.paidCents === totalCents)
  );
}

/** A late GET must never undo an approval or a return, even at equal timestamps. */
export function newerCheckout(previous: StoreCheckout, next: StoreCheckout): boolean {
  if (previous.id !== next.id || next.updatedAt < previous.updatedAt) return false;
  if (moneyReturned(previous)) return moneyReturned(next);
  if (moneyReturned(next) || next.status === "charged_back") return true;
  if (previous.status === "charged_back") return false;
  if (isPartial(previous) && !isPartial(next)) return false;
  if ((previous.refundedCents ?? 0) > (next.refundedCents ?? 0)) return false;
  if (previous.status === "processed" && next.status !== "processed") return false;
  if (next.status === "created" && previous.status !== "created") return false;
  if (endedUnpaid(previous.status) && next.status !== "processed") return false;
  return true;
}

export function payingCheckout(order: OrderPayments) {
  return order.checkouts?.find((checkout) => checkout.id === order.paidCheckoutId);
}

function underWay(status: string): boolean {
  return status === "processing" || status === "action_required";
}

function hasOpenCheckout(order: OrderPayments) {
  return (
    order.checkouts?.some(({ status }) => status === "created" || underWay(status)) ?? false
  );
}

/** Includes unknown states, which must not silently enable another payment. */
export function unmatchedCheckouts(order: OrderPayments): StoreCheckout[] {
  return (order.checkouts ?? []).filter(
    ({ id, status }) =>
      id !== order.paidCheckoutId &&
      status !== "created" &&
      !endedUnpaid(status) &&
      !underWay(status),
  );
}

/** What needs an operator, including a charge we could not fulfill from stock. */
export function hasPaymentToReview(order: OrderPayments): boolean {
  const paying = payingCheckout(order);
  return (
    (order.status === "expired" && hasOpenCheckout(order)) ||
    unmatchedCheckouts(order).some((checkout) => !moneyReturned(checkout)) ||
    (!!paying && !moneyReturned(paying) && !paysOrder(paying, order.totalCents)) ||
    order.refundRequest?.state === "uncertain" ||
    order.refundRequest?.state === "failed"
  );
}

/** The sale history is permanent. Its current payment state can still change. */
export function orderState(order: OrderPayments): StoreOrderState {
  if (!order.checkouts) {
    if (order.payment?.status === "charged_back") return "charged_back";
    if (order.refundedAt !== undefined || order.payment?.status === "refunded")
      return "refunded";
    if (order.payment?.refundedCents) return "review";
    return order.status === "pending" ? "expired" : order.status;
  }
  const paying = payingCheckout(order);
  if (paying) {
    if (paying.status === "charged_back") return "charged_back";
    if (paying.status === "refunded") return "refunded";
    if (!paysOrder(paying, order.totalCents)) return "review";
    if (
      order.refundRequest?.paymentId === paying.id &&
      order.refundRequest.state !== "failed"
    ) {
      return "refunding";
    }
    return "paid";
  }
  if (order.offlinePayment) return "paid";
  const checkouts = order.checkouts;
  if (checkouts.some((checkout) => checkout.status === "charged_back")) return "charged_back";
  if (unmatchedCheckouts(order).some((checkout) => !moneyReturned(checkout))) return "review";
  if (order.status === "expired" && hasOpenCheckout(order)) return "processing";
  if (checkouts.some((checkout) => underWay(checkout.status))) return "processing";
  if (checkouts.some((checkout) => checkout.status === "refunded")) return "refunded";
  if (order.status !== "pending") return order.status;
  return checkouts.at(-1)?.status === "failed" ? "rejected" : "unpaid";
}

export function canPay(state: StoreOrderState): boolean {
  return state === "unpaid" || state === "rejected";
}

/** Don't strand active charges or refund jobs by switching seller accounts. */
export function paymentFlags(order: OrderPayments) {
  const review = hasPaymentToReview(order);
  const state = orderState(order);
  const busy =
    canPay(state) ||
    hasOpenCheckout(order) ||
    state === "refunding" ||
    (!!order.refundRequest && order.refundRequest.state !== "failed") ||
    review;
  return {
    paymentToReview: review ? (true as const) : undefined,
    accountInUse: busy ? (true as const) : undefined,
  };
}
