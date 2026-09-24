import { mapOrderStatus, paymentInfoFromOrder, type PointOrder } from "./mercadopago-point";
import type { PaymentInfo, TerminalPaymentStatus } from "./terminal-payment";

/**
 * Verification and parsing of Mercado Pago webhook deliveries (topic
 * "Order (Mercado Pago)" / `orders`). Written against the Web Crypto API so
 * the same code runs inside a Convex HTTP action and in Node.
 */

/** "ts=1704908010,v1=618c8534…" → its two parts. */
export function parseSignatureHeader(
  header: string | null | undefined,
): { ts: string; v1: string } | undefined {
  if (!header) return undefined;
  const parts = new Map<string, string>();
  for (const segment of header.split(",")) {
    const index = segment.indexOf("=");
    if (index === -1) continue;
    parts.set(segment.slice(0, index).trim(), segment.slice(index + 1).trim());
  }
  const ts = parts.get("ts");
  const v1 = parts.get("v1");
  return ts && v1 ? { ts, v1 } : undefined;
}

/**
 * The string Mercado Pago signs: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
 * where each part is omitted when its value is absent, and an alphanumeric
 * data.id is lowercased (their rule, needed because order ids are uppercase).
 */
export function signatureManifest(parts: {
  dataId?: string | null;
  requestId?: string | null;
  ts: string;
}): string {
  let manifest = "";
  if (parts.dataId) {
    const id = /^[A-Za-z0-9]+$/.test(parts.dataId)
      ? parts.dataId.toLowerCase()
      : parts.dataId;
    manifest += `id:${id};`;
  }
  if (parts.requestId) manifest += `request-id:${parts.requestId};`;
  manifest += `ts:${parts.ts};`;
  return manifest;
}

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(message),
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Length-independent comparison so a wrong signature leaks no timing. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

/**
 * Deliveries whose `ts` is further than this from now are treated as
 * replays: the HMAC alone would stay valid forever for a captured delivery.
 * A late but genuine delivery is answered 401, which Mercado Pago retries,
 * and the register's polling covers the gap meanwhile.
 */
export const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Mercado Pago documents `ts` in seconds; a millisecond value is tolerated. */
function signatureTimestampMs(ts: string): number | undefined {
  if (!/^\d+$/.test(ts)) return undefined;
  const value = Number(ts);
  return value < 1e12 ? value * 1000 : value;
}

export interface VerifyWebhookOptions {
  /** The current time (ms), overridable for tests. */
  now?: number;
  toleranceMs?: number;
}

export async function verifyWebhookSignature(
  input: {
    signatureHeader: string | null | undefined;
    requestId: string | null | undefined;
    dataId: string | null | undefined;
    secret: string;
  },
  options: VerifyWebhookOptions = {},
): Promise<boolean> {
  const signature = parseSignatureHeader(input.signatureHeader);
  if (!signature) return false;
  const sentAt = signatureTimestampMs(signature.ts);
  if (sentAt === undefined) return false;
  const now = options.now ?? Date.now();
  const tolerance = options.toleranceMs ?? SIGNATURE_TOLERANCE_MS;
  if (Math.abs(now - sentAt) > tolerance) return false;
  const expected = await hmacSha256Hex(
    input.secret,
    signatureManifest({
      dataId: input.dataId,
      requestId: input.requestId,
      ts: signature.ts,
    }),
  );
  return constantTimeEqual(expected, signature.v1.toLowerCase());
}

/** What an `orders` notification tells us, already mapped to our vocabulary. */
export interface OrderNotification {
  orderId: string;
  /** order.processed, order.failed, … */
  action?: string;
  externalReference?: string;
  status: TerminalPaymentStatus;
  statusDetail?: string;
  payment: PaymentInfo;
}

interface NotificationBody {
  action?: string;
  type?: string;
  data?: Partial<PointOrder> & { id?: string };
}

/**
 * Parses the JSON body of a notification. Returns undefined for topics other
 * than orders (they are acknowledged and ignored) and for malformed bodies.
 */
export function parseOrderNotification(
  body: unknown,
): OrderNotification | undefined {
  if (!body || typeof body !== "object") return undefined;
  const notification = body as NotificationBody;
  const isOrder =
    notification.type === "order" ||
    (typeof notification.action === "string" &&
      notification.action.startsWith("order."));
  const data = notification.data;
  if (!isOrder || !data || typeof data.id !== "string" || data.id === "") {
    return undefined;
  }
  const order: PointOrder = {
    id: data.id,
    status: typeof data.status === "string" ? data.status : "",
    status_detail: data.status_detail,
    external_reference: data.external_reference,
    transactions: data.transactions,
  };
  // Some actions arrive without data.status; the action name still says it.
  const rawStatus =
    order.status ||
    (notification.action?.startsWith("order.")
      ? notification.action.slice("order.".length)
      : "");
  return {
    orderId: order.id,
    action: notification.action,
    externalReference: order.external_reference,
    status: mapOrderStatus(rawStatus),
    statusDetail: order.status_detail,
    payment: paymentInfoFromOrder(order),
  };
}

export type WebhookReadResult =
  | { ok: true; notification: OrderNotification | undefined }
  | { ok: false; status: number; reason: string };

/**
 * Authenticates a delivery and extracts the order notification from it. The
 * caller decides how to persist; every branch of the result maps to an HTTP
 * response (400/401 are Mercado Pago's cue to retry later).
 */
export async function readOrderWebhook(
  request: Request,
  secret: string,
  options: VerifyWebhookOptions = {},
): Promise<WebhookReadResult> {
  const url = new URL(request.url);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, status: 400, reason: "El cuerpo no es JSON." };
  }
  const bodyId =
    body && typeof body === "object"
      ? (body as NotificationBody).data?.id
      : undefined;
  const dataId = url.searchParams.get("data.id") ?? bodyId ?? undefined;
  const valid = await verifyWebhookSignature(
    {
      signatureHeader: request.headers.get("x-signature"),
      requestId: request.headers.get("x-request-id"),
      dataId,
      secret,
    },
    options,
  );
  if (!valid) {
    return {
      ok: false,
      status: 401,
      reason: "Firma x-signature inválida o vencida.",
    };
  }
  return { ok: true, notification: parseOrderNotification(body) };
}

export interface OrderWebhookHandlerOptions {
  /**
   * The secret Mercado Pago signs deliveries with, read per delivery so a
   * rotation needs no redeploy; undefined when the deployment lacks it.
   */
  secret: () => string | undefined;
  /** Applies the status to the charge with that order id; false when none has it. */
  apply: (notification: OrderNotification) => Promise<boolean>;
}

/**
 * The whole HTTP side of an `orders` webhook, shared by every app's Convex
 * router: authenticates the delivery (see readOrderWebhook), acknowledges
 * other topics without retries, hands an order notification to `apply` and
 * answers Mercado Pago, which expects a 2xx within 22 s and retries
 * otherwise — so nothing slow happens here; the factura is emitted by the
 * app's server, which holds the merchant's token and the ARCA credentials.
 */
export async function handleOrderWebhook(
  request: Request,
  options: OrderWebhookHandlerOptions,
): Promise<Response> {
  const secret = options.secret();
  if (!secret) {
    console.error(
      "MERCADOPAGO_WEBHOOK_SECRET no está configurada en Convex; notificación descartada.",
    );
    return new Response("Webhook secret not configured", { status: 500 });
  }
  const read = await readOrderWebhook(request, secret);
  if (!read.ok) {
    console.warn(`Webhook de Mercado Pago rechazado: ${read.reason}`);
    return new Response(read.reason, { status: read.status });
  }
  // Other topics (payment, …) are acknowledged so they are not retried.
  if (!read.notification) return new Response(null, { status: 200 });

  const matched = await options.apply(read.notification);
  if (!matched) {
    console.warn(
      `Webhook de Mercado Pago para una orden desconocida: ${read.notification.orderId}`,
    );
  }
  return new Response(null, { status: 200 });
}
