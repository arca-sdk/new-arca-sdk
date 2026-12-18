/**
 * Verification and reading of Rebill's webhook deliveries. Written against
 * the Web Crypto API so the same code runs inside a Convex HTTP action and
 * under Vitest.
 */

/** Hex HMAC-SHA256 of `message`, which is how Rebill signs a delivery. */
export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Length-independent comparison so a wrong signature leaks no timing. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

/**
 * Whether `header` (x-rebill-signature) signs `rawBody`. The header is the
 * bare hex digest of the body as it arrived, keyed with the webhook's secret
 * exactly as Rebill shows it, `whsec_` prefix included.
 */
export async function isValidRebillSignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (!header || !rawBody) return false;
  const expected = await hmacSha256Hex(secret, rawBody);
  return constantTimeEqual(header.trim().toLowerCase(), expected);
}

/** What a delivery says that the POS acts on. */
export interface RebillNotification {
  /** Stable across the retries of one delivery: the deduplication key. */
  logId: string;
  event: string;
  /** The subscription the event is about, when it is about one. */
  subscriptionId?: string;
  /**
   * The payment link a first payment came through, which is how a new
   * subscription finds the business that asked for that link.
   */
  paymentLinkId?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Reads a delivery. Only the ids are taken from it: the state of the
 * subscription is then asked from Rebill's API, because a delivery carries
 * no timestamp (an old one can be replayed) and the events disagree on
 * which fields they bring.
 *
 * Where the subscription id lives depends on the event: `payment.created`
 * has it next to the payment, `subscription.created` nests the subscription,
 * and `subscription.updated` / `subscription.renewal_soon` are the
 * subscription itself. `payment.updated` (refunds, chargebacks) names no
 * subscription and changes none.
 */
export function readRebillNotification(body: unknown): RebillNotification | undefined {
  const root = asRecord(body);
  const webhook = asRecord(root["webhook"]);
  const logId = asId(webhook["logId"]);
  const event = asId(webhook["event"]);
  if (!logId || !event) return undefined;

  const data = asRecord(root["data"]);
  switch (event) {
    case "payment.created":
      return {
        logId,
        event,
        subscriptionId: asId(data["subscriptionId"]),
        // Hosted checkout metadata can include URL parameters. Without the
        // provider's own link ID, let sync verify the payment and checkout.
        paymentLinkId: asId(data["paymentLinkId"]),
      };
    case "subscription.created":
      return { logId, event, subscriptionId: asId(asRecord(data["subscription"])["id"]) };
    case "subscription.updated":
    case "subscription.renewal_soon":
      return { logId, event, subscriptionId: asId(data["id"]) };
    default:
      return { logId, event };
  }
}
