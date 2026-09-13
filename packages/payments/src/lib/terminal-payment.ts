/**
 * Vendor-agnostic view of a charge the register pushed to a payment terminal.
 * The Convex rows of every app and the UI that drives a charge share these
 * types, so a second vendor (e.g. Nave Point) only adds a client, not a new
 * lifecycle.
 */

/**
 * Where an app-initiated charge stands. "pending" covers the whole window in
 * which the customer can still pay (created at the vendor, shown on the
 * device); every other value is settled and never goes back to pending.
 */
export const TERMINAL_PAYMENT_STATUSES = [
  "pending",
  "approved",
  "failed",
  "canceled",
  "expired",
  "action_required",
  "refunded",
] as const;

export type TerminalPaymentStatus = (typeof TERMINAL_PAYMENT_STATUSES)[number];

/** Statuses the vendor never moves away from (approved can still be refunded). */
const FINAL_STATUSES: ReadonlySet<TerminalPaymentStatus> = new Set([
  "approved",
  "failed",
  "canceled",
  "expired",
  "refunded",
]);

/**
 * Whether a status update may replace the current one. Webhooks and polls
 * race each other, so a stale "pending" must never overwrite an "approved",
 * and a settled failure stays settled; a refund is the only move out of
 * approved.
 */
export function canTransition(
  from: TerminalPaymentStatus,
  to: TerminalPaymentStatus,
): boolean {
  if (from === to) return true;
  if (from === "approved") return to === "refunded";
  return !FINAL_STATUSES.has(from);
}

/** How the customer paid, as reported by the vendor for an approved charge. */
export interface PaymentInfo {
  provider: "mercadopago_point";
  /** The vendor's order id (Mercado Pago: ORD…), for reconciliation. */
  orderId: string;
  /** Brand / wallet id as the vendor names it (visa, master, debvisa, account_money…). */
  methodId?: string;
  /** credit_card, debit_card, account_money, qr… */
  methodType?: string;
  installments?: number;
  /** Acquirer authorization code printed on the customer's voucher. */
  authorizationCode?: string;
  lastFourDigits?: string;
}

/** The fields of a terminal-payment row the browser needs to follow a charge. */
export interface TerminalPaymentSnapshot {
  /** Our own id for the charge; doubles as the vendor's external reference. */
  reference: string;
  status: TerminalPaymentStatus;
  /** Vendor detail behind the status (accredited, cc_rejected_bad_filled…). */
  statusDetail?: string;
  amountCents: number;
  /** When the vendor stops accepting the payment (ms). */
  expiresAt: number;
  payment?: PaymentInfo;
  /** Set once the ARCA emission ran for the approved charge. */
  invoiceStatus?: "approved" | "rejected";
  /** Why the emission could not run (WSFE down…); cleared on the next attempt. */
  invoiceError?: string;
}

/** True once the charge can no longer be paid. */
export function isSettled(status: TerminalPaymentStatus): boolean {
  return status !== "pending";
}

/** The charge was paid but its factura is still missing or was rejected. */
export function needsInvoice(
  payment: Pick<TerminalPaymentSnapshot, "status" | "invoiceStatus">,
): boolean {
  return payment.status === "approved" && payment.invoiceStatus !== "approved";
}

/**
 * The charge is not done with: the customer may still pay, the cashier has
 * to verify the device, or it was paid without an approved factura. These
 * are the rows the register follows and lists as unfinished.
 */
export function needsAttention(
  payment: Pick<TerminalPaymentSnapshot, "status" | "invoiceStatus">,
): boolean {
  return (
    payment.status === "pending" ||
    payment.status === "action_required" ||
    needsInvoice(payment)
  );
}

const STATUS_LABELS: Record<TerminalPaymentStatus, string> = {
  pending: "Esperando el pago en la terminal",
  approved: "Pago aprobado",
  failed: "Pago rechazado",
  canceled: "Cobro cancelado",
  expired: "Cobro vencido",
  action_required: "Verificá el resultado en la terminal",
  refunded: "Pago devuelto",
};

export function terminalPaymentStatusLabel(
  status: TerminalPaymentStatus,
): string {
  return STATUS_LABELS[status];
}

const METHOD_TYPE_LABELS: Record<string, string> = {
  credit_card: "Tarjeta de crédito",
  debit_card: "Tarjeta de débito",
  prepaid_card: "Tarjeta prepaga",
  account_money: "Dinero en cuenta",
  qr: "QR",
  bank_transfer: "Transferencia",
};

/** Mercado Pago prefixes debit brands with "deb" (debvisa, debmaster). */
function brandLabel(methodId: string): string {
  const brand = methodId.replace(/^deb/, "");
  if (brand === "account_money") return "";
  return brand.charAt(0).toUpperCase() + brand.slice(1);
}

/**
 * "Tarjeta de débito Visa", "Dinero en cuenta", "QR"… for the ticket and the
 * screen. Falls back to the raw vendor ids so nothing is ever lost.
 */
export function describePaymentMethod(payment: PaymentInfo): string {
  const type = payment.methodType
    ? (METHOD_TYPE_LABELS[payment.methodType] ?? payment.methodType)
    : undefined;
  const brand = payment.methodId ? brandLabel(payment.methodId) : "";
  const parts = [type, brand].filter((part) => part);
  return parts.length > 0 ? parts.join(" ") : "Mercado Pago Point";
}
