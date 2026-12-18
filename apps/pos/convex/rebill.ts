/**
 * The few calls the POS makes to Rebill's API (https://docs.rebill.com, v3),
 * which bills the subscription of each business. Plain helpers for the
 * actions in billing.ts: nothing here is a Convex function.
 */

import { paidMonthEndsAt } from "../src/lib/subscription";

/** Convex exposes deployment env vars on `process.env`, without Node's types. */
declare const process: { env: Record<string, string | undefined> };

const REBILL_API_URL = "https://api.rebill.com/v3";

/** A deployment variable set with `npx convex env set`, or a clear failure. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta configurar ${name} en el deployment de Convex.`);
  }
  return value;
}

/** Thrown for any non-2xx answer, with Rebill's own message. */
export class RebillError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Rebill answers errors in more than one shape: `message` is a string, or a
 * list of strings for a validation error.
 */
function errorMessage(body: unknown, status: number): string {
  const message =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)["message"]
      : undefined;
  if (typeof message === "string") return message;
  if (Array.isArray(message)) return message.join("; ");
  return `Rebill respondió ${status}.`;
}

/**
 * How long Rebill gets to answer. Without it a request that hangs holds the
 * action until Convex's own limit, and the retry of a sync only starts once
 * the request it waits on has failed.
 */
const REBILL_TIMEOUT_MS = 15_000;

async function rebillFetch(
  path: string,
  init: { method: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown },
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REBILL_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${REBILL_API_URL}${path}`, {
      method: init.method,
      headers: {
        "x-api-key": requireEnv("REBILL_SECRET_KEY"),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    text = await response.text();
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Rebill no respondió en ${REBILL_TIMEOUT_MS / 1000} segundos.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    throw new RebillError(response.status, errorMessage(body, response.status));
  }
  return body;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export interface RebillPaymentLink {
  id: string;
  url: string;
}

/**
 * A hosted checkout for the POS plan, cards only: Rebill renews a card by
 * itself, while a transfer is a bill the owner has to remember to pay every
 * month. A plan link can be paid more than once (Rebill ignores `isSingleUse`
 * on them), so each business gets its own and billing.ts deletes it once it
 * has been used.
 */
export async function createPaymentLink(input: {
  planId: string;
  /** Where Rebill sends the browser afterwards. It rejects localhost. */
  returnUrl?: string;
}): Promise<RebillPaymentLink> {
  const body = asRecord(
    await rebillFetch("/payment-links", {
      method: "POST",
      body: {
        title: [{ language: "es", text: "Suscripción a POS ARCA" }],
        paymentMethods: [{ currency: "ARS", methods: ["card"] }],
        plan: { id: input.planId },
        ...(input.returnUrl
          ? { redirectUrls: { approved: input.returnUrl, rejected: input.returnUrl } }
          : {}),
      },
    }),
  );
  const id = asString(body["id"]);
  const url = asString(body["url"]);
  if (!id || !url) {
    throw new Error("Rebill no devolvió el link de pago.");
  }
  return { id, url };
}

/** Best effort: a link that is already gone is what was wanted. */
export async function deletePaymentLink(id: string): Promise<void> {
  try {
    await rebillFetch(`/payment-links/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (error) {
    if (!(error instanceof RebillError) || error.status !== 404) throw error;
  }
}

export interface RebillSubscription {
  id: string;
  /** active | paused | retrying | defaulted | cancelled | finished | processing */
  status: string;
  statusDetail?: string;
  updatedAt: number;
  /** When Rebill charges next (ms since epoch). Absent once cancelled or finished. */
  nextChargeDate?: number;
  cardLast4?: string;
}

function readSubscription(expectedId: string, raw: unknown): RebillSubscription {
  const root = asRecord(raw);
  // The reference documents the object both bare and under `subscription`.
  const body = "subscription" in root ? asRecord(root["subscription"]) : root;
  const id = asString(body["id"]);
  const status = asString(body["status"]);
  const updatedAt = Date.parse(asString(body["updatedAt"]) ?? "");
  if (id !== expectedId || !status || !Number.isFinite(updatedAt)) {
    throw new Error("Rebill devolvió una suscripción inválida.");
  }
  const nextChargeDate = Date.parse(asString(body["nextChargeDate"]) ?? "");
  return {
    id,
    status,
    statusDetail: asString(body["statusDetail"]),
    updatedAt,
    nextChargeDate: Number.isNaN(nextChargeDate) ? undefined : nextChargeDate,
    cardLast4: asString(asRecord(body["card"])["lastFourDigits"]),
  };
}

async function getSubscription(id: string): Promise<RebillSubscription> {
  return readSubscription(
    id,
    await rebillFetch(`/subscriptions/${encodeURIComponent(id)}`, { method: "GET" }),
  );
}

/**
 * A scheduled debit can be moved independently of the paid month. Look up
 * the latest approved payment for this subscription, including on cancellation.
 */
export async function billingSnapshot(id: string) {
  const subscription = await getSubscription(id);
  if (subscription.status === "processing") return subscription;
  const { records } = asRecord(
    await rebillFetch("/payments/search", {
      method: "POST",
      body: {
        filters: { subscriptionId: id, status: ["approved"] },
        pagination: { limit: 1, offset: 0, sort: "created_at", order: "DESC" },
      },
    }),
  );
  if (!Array.isArray(records)) throw new Error("Rebill no devolvió los pagos.");
  if (records.length === 0) return subscription;
  const payment = asRecord(records[0]);
  const paidAt = Date.parse(asString(payment["createdAt"]) ?? "");
  if (
    payment["subscriptionId"] !== id ||
    payment["status"] !== "approved" ||
    !Number.isFinite(paidAt)
  ) {
    throw new Error("Rebill devolvió un pago inválido para la suscripción.");
  }

  return { ...subscription, paidThrough: paidMonthEndsAt(paidAt) };
}

/**
 * Ends a subscription. Rebill cancels on the spot and for good: there is no
 * "at the end of the period", so whoever calls this keeps the days already
 * paid for on its own side.
 */
export async function cancelSubscription(id: string): Promise<RebillSubscription> {
  return readSubscription(
    id,
    await rebillFetch(`/subscriptions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { status: "cancelled" },
    }),
  );
}

/**
 * Makes sure a subscription charges no more, for the cleanup of one a
 * business should not have. Rebill refuses to cancel what is already
 * cancelled or finished, and a retried cleanup would hit that refusal
 * forever, so the state is read first; one that no longer exists is done too.
 */
export async function endSubscription(id: string, claim: () => Promise<boolean>): Promise<boolean> {
  function missing(error: unknown) {
    if (!(error instanceof RebillError) || error.status !== 404) throw error;
    return null;
  }
  const current = await getSubscription(id).catch(missing);
  if (!(await claim())) return false;
  if (current && current.status !== "cancelled" && current.status !== "finished") {
    await cancelSubscription(id).catch(missing);
  }
  return true;
}

/** A Rebill page, valid for a few days, where the owner enters another card. */
export async function createCardUpdateLink(id: string): Promise<string> {
  const body = asRecord(
    await rebillFetch(`/subscriptions/${encodeURIComponent(id)}/card/update-link`, {
      method: "POST",
    }),
  );
  const url = asString(body["url"]);
  if (!url) {
    throw new Error("Rebill no devolvió el link para cambiar la tarjeta.");
  }
  return url;
}
