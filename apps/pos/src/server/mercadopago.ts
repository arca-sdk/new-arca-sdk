import { createHmac, timingSafeEqual } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { moneyReturned } from "#/lib/store";

/*
 * The slice of Mercado Pago's REST API the online store uses: Checkout Pro
 * preferences, payments, and the signature of webhook notifications. Every call runs with
 * the access token of the business that sells, so the money goes to its
 * account.
 */

const API_URL = "https://api.mercadopago.com";
const TIMEOUT_MS = 15_000;

/** An HTTP refusal. Network failures and unreadable replies leave a write uncertain. */
export class MercadoPagoError extends Schema.TaggedError<MercadoPagoError>()(
  "MercadoPagoError",
  { status: Schema.Number },
) {
  override get message() {
    return `Mercado Pago respondió ${this.status}.`;
  }
}

class InvalidMercadoPagoResponse extends Schema.TaggedError<InvalidMercadoPagoResponse>()(
  "InvalidMercadoPagoResponse",
  { operation: Schema.Literals(["account", "preference", "payment", "refund", "search"]) },
) {
  override get message() {
    return this.operation === "preference"
      ? "Mercado Pago no devolvió el link de pago."
      : "Mercado Pago devolvió una respuesta inválida.";
  }
}

/** Provide fetch at the TanStack handler or webhook boundary. */
export function runMercadoPago<A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) {
  return Effect.runPromise(effect.pipe(Effect.provide(FetchHttpClient.layer)));
}

function call<A>(
  operation: InvalidMercadoPagoResponse["operation"],
  schema: Schema.Decoder<A>,
  accessToken: string,
  path: string,
  post?: { body: unknown; idempotencyKey: string },
) {
  return Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const url = `${API_URL}${path}`;
    const request = post
      ? HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeader("x-idempotency-key", post.idempotencyKey),
          HttpClientRequest.bodyJsonUnsafe(post.body),
        )
      : HttpClientRequest.get(url);
    const response = yield* client.execute(HttpClientRequest.bearerToken(request, accessToken));
    if (response.status < 200 || response.status >= 300) {
      return yield* new MercadoPagoError({ status: response.status });
    }

    // Never put a raw payment, credential, or decoder diagnostic into a
    // seller-facing error. Only the fields the store uses cross this boundary.
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(schema))(
      yield* response.text,
    );
    if (Option.isNone(decoded)) return yield* new InvalidMercadoPagoResponse({ operation });
    return decoded.value;
  }).pipe(Effect.scoped, Effect.timeout(TIMEOUT_MS));
}

const MercadoPagoAccount = Schema.Struct({
  id: Schema.Finite,
  nickname: Schema.optional(Schema.String),
  site_id: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
});
export type MercadoPagoAccount = typeof MercadoPagoAccount.Type;

export function getAccount(accessToken: string) {
  return call("account", MercadoPagoAccount, accessToken, "/users/me");
}

/**
 * Whether a token collects into a test account, whose payments are
 * simulated. The prefix doesn't tell: today's test credentials start with
 * APP_USR- like production ones (TEST- is the older kind). The account
 * does: Mercado Pago tags a test account "test_user".
 */
export function isTestAccount(
  accessToken: string,
  account: Pick<MercadoPagoAccount, "tags">,
): boolean {
  return accessToken.startsWith("TEST-") || (account.tags ?? []).includes("test_user");
}

/** A line of the order as the buyer pays it. */
export interface PreferenceLine {
  name: string;
  quantity: number;
  /** What the line charges, after its promotion. */
  totalCents: number;
}

export interface PreferenceInput {
  /** The order id: the preference's external_reference. */
  orderId: string;
  /** The store's name, for the buyer's card statement. */
  storeName: string;
  lines: PreferenceLine[];
  buyer: { name: string; email: string; phone: string };
  /** The order page, where Mercado Pago sends the buyer back. */
  returnUrl: string;
  /** The webhook; omitted where Mercado Pago cannot reach it (localhost). */
  notificationUrl?: string;
  /** Past this, the preference no longer takes payments. */
  expiresAt: Date;
}

/**
 * The ISO 8601 form Mercado Pago's examples use, in Buenos Aires time
 * (UTC−3 all year): 2026-10-09T12:00:00.000-03:00.
 */
export function buenosAiresIso(date: Date): string {
  return new Date(date.getTime() - 3 * 60 * 60 * 1000).toISOString().replace("Z", "-03:00");
}

/** The longest statement_descriptor Checkout Pro takes. */
const STATEMENT_DESCRIPTOR_MAX_LENGTH = 13;

/**
 * What the buyer's card statement shows for the charge: the store's name
 * in plain letters, digits and spaces, cut to the 13 characters Mercado
 * Pago takes ("Almacén Don Pepe" → "Almacen Don P"). Undefined when
 * nothing is left; Mercado Pago then shows its default.
 */
export function statementDescriptor(storeName: string): string | undefined {
  const plain = storeName
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .slice(0, STATEMENT_DESCRIPTOR_MAX_LENGTH)
    .trim();
  return plain || undefined;
}

/**
 * The Checkout Pro preference of an order. Each line goes as one item of
 * its whole charged amount ("Galletitas × 3"), because a promotion's total
 * is rarely a whole number of cents per unit; Mercado Pago charges the sum,
 * which is the order's total. The buyer's phone goes as its digits, since
 * an area code cannot be told apart reliably. auto_return needs HTTPS back
 * URLs, so a local store returns the buyer by a click instead.
 */
export function preferenceBody(input: PreferenceInput) {
  const secure = input.returnUrl.startsWith("https://");
  const descriptor = statementDescriptor(input.storeName);
  return {
    items: input.lines.map((line, index) => ({
      id: String(index + 1),
      title: line.quantity === 1 ? line.name : `${line.name} × ${line.quantity}`,
      quantity: 1,
      unit_price: line.totalCents / 100,
      currency_id: "ARS",
    })),
    payer: {
      name: input.buyer.name,
      email: input.buyer.email,
      phone: { number: input.buyer.phone.replace(/\D/g, "") },
    },
    ...(descriptor ? { statement_descriptor: descriptor } : {}),
    external_reference: input.orderId,
    back_urls: {
      success: input.returnUrl,
      pending: input.returnUrl,
      failure: input.returnUrl,
    },
    ...(secure ? { auto_return: "approved" } : {}),
    ...(input.notificationUrl ? { notification_url: input.notificationUrl } : {}),
    expires: true,
    expiration_date_to: buenosAiresIso(input.expiresAt),
  };
}

/**
 * Creates the preference. The order id is the idempotency key, so a retry
 * after a lost response gets the same preference instead of a second one.
 */
export function createPreference(accessToken: string, input: PreferenceInput) {
  return call(
    "preference",
    Schema.Struct({ id: Schema.NonEmptyString, init_point: Schema.NonEmptyString }),
    accessToken,
    "/checkout/preferences",
    { body: preferenceBody(input), idempotencyKey: input.orderId },
  ).pipe(Effect.map(({ id, init_point }) => ({ id, checkoutUrl: init_point })));
}

const RawPayment = Schema.Struct({
  id: Schema.Union([Schema.Finite, Schema.NonEmptyString]),
  status: Schema.NonEmptyString,
  status_detail: Schema.optional(Schema.NullOr(Schema.String)),
  transaction_amount: Schema.Finite,
  transaction_amount_refunded: Schema.optional(Schema.NullOr(Schema.Finite)),
  currency_id: Schema.NonEmptyString,
  external_reference: Schema.optional(Schema.NullOr(Schema.String)),
  date_created: Schema.optional(Schema.NullOr(Schema.String)),
});
export type RawPayment = typeof RawPayment.Type;

/** A payment in the shape storeServer.recordPayment stores. */
export function storePayment(raw: RawPayment) {
  const refundedCents = Math.round((raw.transaction_amount_refunded ?? 0) * 100);
  return {
    id: String(raw.id),
    status: raw.status,
    statusDetail: raw.status_detail || undefined,
    amountCents: Math.round(raw.transaction_amount * 100),
    currency: raw.currency_id,
    ...(refundedCents > 0 ? { refundedCents } : {}),
  };
}

/** The payment, or null when this account has none with that id. */
export function getPayment(accessToken: string, paymentId: string) {
  return call(
    "payment",
    RawPayment,
    accessToken,
    `/v1/payments/${encodeURIComponent(paymentId)}`,
  ).pipe(
    Effect.catchTags({
      MercadoPagoError: (error) =>
        error.status === 404 ? Effect.succeed(null) : Effect.fail(error),
    }),
  );
}

/**
 * Send the refund exactly once, then reconcile with the payment even after
 * a lost answer. Only reads are retried. A definitive refusal frees the
 * request unless an earlier attempt already refunded the payment.
 */
export const refundAndReconcile = Effect.fn("MercadoPago.refundAndReconcile")(function* (
  accessToken: string,
  paymentId: string,
  idempotencyKey: string,
  callbacks: {
    record: (reference: string, payment: RawPayment) => Promise<unknown>;
    dropRequest: () => Promise<unknown>;
  },
) {
  const refund = yield* Effect.result(
    call(
      "refund",
      Schema.Struct({ id: Schema.Union([Schema.Finite, Schema.NonEmptyString]) }),
      accessToken,
      `/v1/payments/${encodeURIComponent(paymentId)}/refunds`,
      { body: {}, idempotencyKey },
    ),
  );
  const read = yield* Effect.result(
    getPayment(accessToken, paymentId).pipe(Effect.retry({ times: 1 })),
  );
  const payment = Result.isSuccess(read) ? read.success : null;
  const reference = payment?.external_reference;
  if (payment && reference) {
    yield* Effect.promise(() => callbacks.record(reference, payment));
  }
  if (Result.isFailure(refund) && payment?.status !== "refunded") {
    const error = refund.failure;
    if (error._tag === "MercadoPagoError" && error.status < 500) {
      yield* Effect.promise(() => callbacks.dropRequest());
    }
    return yield* Effect.fail(error);
  }
  if (Result.isFailure(read)) return yield* Effect.fail(read.failure);
  return { status: payment?.status };
});

/** The payments of an order (by external_reference), newest first. */
export function searchOrderPayments(accessToken: string, orderId: string) {
  const query = new URLSearchParams({
    external_reference: orderId,
    sort: "date_created",
    criteria: "desc",
    limit: "30",
  });
  return call(
    "search",
    Schema.Struct({ results: Schema.optional(Schema.Array(RawPayment)) }),
    accessToken,
    `/v1/payments/search?${query}`,
  ).pipe(Effect.map((result) => result.results ?? []));
}

/**
 * The payments of an order worth recording, oldest first: every one that
 * took money, approved or since refunded or charged back (one pays the
 * order; another is money the business has to look at, or already gave
 * back), or, when none did, only the latest attempt, for the order page.
 */
export function paymentsToRecord(payments: readonly RawPayment[]): RawPayment[] {
  const oldestFirst = [...payments].sort((a, b) =>
    (a.date_created ?? "").localeCompare(b.date_created ?? ""),
  );
  const tookMoney = oldestFirst.filter(
    (payment) => payment.status === "approved" || moneyReturned(payment.status),
  );
  if (tookMoney.length > 0) return tookMoney;
  return oldestFirst.slice(-1);
}

/**
 * Checks the x-signature of a webhook notification: an HMAC-SHA256, keyed
 * with the application's webhook secret, of
 * `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (a part whose value is
 * missing is left out), as Mercado Pago's own SDK builds it. The id is
 * lowercased, as Mercado Pago documents for alphanumeric ids.
 */
export function isValidWebhookSignature(input: {
  xSignature: string | null;
  xRequestId: string | null;
  dataId: string | null;
  secret: string;
}): boolean {
  if (!input.xSignature) return false;
  let ts: string | undefined;
  let hash: string | undefined;
  for (const part of input.xSignature.split(",")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim().toLowerCase();
    const value = part.slice(separator + 1).trim();
    if (key === "ts") ts = value;
    else if (key === "v1") hash = value;
  }
  if (!ts || !/^\d+$/.test(ts) || !hash) return false;
  const parts = [];
  const dataId = input.dataId?.trim().toLowerCase();
  if (dataId) parts.push(`id:${dataId}`);
  const requestId = input.xRequestId?.trim();
  if (requestId) parts.push(`request-id:${requestId}`);
  parts.push(`ts:${ts}`);
  const expected = createHmac("sha256", input.secret)
    .update(`${parts.join(";")};`)
    .digest("hex");
  const received = hash.toLowerCase();
  return (
    expected.length === received.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(received))
  );
}
