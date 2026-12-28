import { createHmac, timingSafeEqual } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { isCheckoutId, type StoreCheckout } from "../lib/store-payments";

/*
 * The slice of Mercado Pago's REST API the online store uses: Checkout Pro
 * Orders, cancellations, refunds and signed notifications. Every call runs with
 * the access token of the business that sells, so the money goes to its
 * account.
 */

const API_URL = "https://api.mercadopago.com";
const TIMEOUT_MS = 15_000;

/** An HTTP refusal. Network failures and unreadable replies leave a write uncertain. */
export class MercadoPagoError extends Schema.TaggedError<MercadoPagoError>()(
  "MercadoPagoError",
  { status: Schema.Number, code: Schema.optional(Schema.String) },
) {
  get retryable() {
    return (
      this.status === 408 || this.status === 423 || this.status === 429 || this.status >= 500
    );
  }

  override get message() {
    return `Mercado Pago respondió ${this.status}.`;
  }
}

class InvalidMercadoPagoResponse extends Schema.TaggedError<InvalidMercadoPagoResponse>()(
  "InvalidMercadoPagoResponse",
  { operation: Schema.Literals(["account", "create", "order", "refund", "cancel"]) },
) {
  override get message() {
    return this.operation === "create"
      ? "Mercado Pago no devolvió el link de pago."
      : "Mercado Pago devolvió una respuesta inválida.";
  }
}

const parseRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      errors: Schema.Array(Schema.Struct({ code: Schema.String })),
    }),
  ),
);

/** Provide fetch at the TanStack or Convex action boundary. */
export function runMercadoPago<A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) {
  return Effect.runPromise(effect.pipe(Effect.provide(FetchHttpClient.layer)));
}

function call<A>(
  operation: InvalidMercadoPagoResponse["operation"],
  schema: Schema.Decoder<A>,
  accessToken: string,
  path: string,
  post?: { body?: unknown; idempotencyKey: string },
) {
  return Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const url = `${API_URL}${path}`;
    const request = post
      ? HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeader("x-idempotency-key", post.idempotencyKey),
          (req) =>
            post.body === undefined ? req : HttpClientRequest.bodyJsonUnsafe(post.body)(req),
        )
      : HttpClientRequest.get(url);
    const response = yield* client.execute(HttpClientRequest.bearerToken(request, accessToken));
    const text = yield* response.text;
    if (response.status < 200 || response.status >= 300) {
      const code = Option.getOrUndefined(parseRefusal(text))?.errors[0]?.code;
      return yield* new MercadoPagoError({ status: response.status, code });
    }

    // Never put a raw payment, credential, or decoder diagnostic into a
    // seller-facing error. Only the fields the store uses cross this boundary.
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(schema))(
      text || (operation === "cancel" || operation === "refund" ? "{}" : ""),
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

/** Keep the most recognizable part on short bank statements. */
const STATEMENT_DESCRIPTOR_MAX_LENGTH = 13;

/**
 * What the buyer's card statement shows for the charge: the store's name
 * in plain letters, digits and spaces, cut to 13 characters ("Almacén Don Pepe" → "Almacen Don P"). Undefined when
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

export interface CheckoutInput {
  orderId: string;
  storeName: string;
  buyer: { name: string; email: string; phone: string };
  lines: readonly { name: string; quantity: number; totalCents: number }[];
  returnUrl: string;
  durationMs: number;
}

function amount(cents: number) {
  return (cents / 100).toFixed(2);
}

/**
 * Preserve the register's exact line totals, even when a promotion cannot
 * be divided into whole cents per unit. A free line has no charge to send.
 * No offline vouchers that may take days to settle against a short hold.
 */
export function checkoutBody(input: CheckoutInput) {
  const [firstName, ...lastName] = input.buyer.name.split(" ");
  const descriptor = statementDescriptor(input.storeName);
  const minutes = Math.max(1, Math.floor(input.durationMs / 60_000));
  return {
    type: "online",
    processing_mode: "manual",
    external_reference: input.orderId,
    expiration_time: `PT${minutes}M`,
    total_amount: amount(input.lines.reduce((sum, line) => sum + line.totalCents, 0)),
    items: input.lines.flatMap((line, index) =>
      line.totalCents === 0
        ? []
        : [
            {
              external_code: String(index + 1),
              title: (line.quantity === 1
                ? line.name
                : `${line.name} × ${line.quantity}`
              ).slice(0, 256),
              quantity: 1,
              unit_price: amount(line.totalCents),
            },
          ],
    ),
    payer: {
      first_name: firstName,
      ...(lastName.length > 0 ? { last_name: lastName.join(" ") } : {}),
      email: input.buyer.email,
      phone: { number: input.buyer.phone.replace(/\D/g, "") },
    },
    config: {
      ...(descriptor ? { statement_descriptor: descriptor } : {}),
      payment_method: { not_allowed_types: ["ticket"] },
      online: {
        success_url: input.returnUrl,
        pending_url: input.returnUrl,
        failure_url: input.returnUrl,
        ...(input.returnUrl.startsWith("https://") ? { auto_return: "approved" } : {}),
      },
    },
  };
}

const Created = Schema.Struct({
  id: Schema.String.check(Schema.makeFilter(isCheckoutId)),
  checkout_url: Schema.String.check(
    Schema.makeFilter((value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password;
      } catch {
        return false;
      }
    }),
  ),
});

export function createCheckout(
  accessToken: string,
  input: CheckoutInput,
  idempotencyKey: string,
) {
  return call("create", Created, accessToken, "/v1/orders", {
    idempotencyKey,
    body: checkoutBody(input),
  }).pipe(Effect.map(({ id, checkout_url }) => ({ id, url: checkout_url })));
}

const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const price = Schema.Union([Schema.Finite, Schema.NonEmptyString]);
const optionalPrice = Schema.optional(Schema.NullOr(price));
const RawOrder = Schema.Struct({
  id: Schema.NonEmptyString,
  status: Schema.NonEmptyString,
  status_detail: optionalText,
  external_reference: optionalText,
  currency: Schema.NonEmptyString,
  total_amount: price,
  total_paid_amount: optionalPrice,
  total_refunded_amount: optionalPrice,
  transactions: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        payments: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                amount: optionalPrice,
                status: optionalText,
                status_detail: optionalText,
              }),
            ),
          ),
        ),
      }),
    ),
  ),
  last_updated_date: optionalText,
  created_date: optionalText,
});

/** A third decimal must never round a wrong amount into an approval. */
function cents(value: string | number): number | undefined {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value));
  if (!match) return undefined;
  const result = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : undefined;
}

function decodeOrder(id: string, raw: typeof RawOrder.Type) {
  const amountCents = cents(raw.total_amount);
  const paidCents = raw.total_paid_amount == null ? undefined : cents(raw.total_paid_amount);
  const refundedCents =
    raw.total_refunded_amount == null ? undefined : cents(raw.total_refunded_amount);
  if (
    id !== raw.id ||
    amountCents === undefined ||
    amountCents <= 0 ||
    (raw.total_paid_amount != null && paidCents === undefined) ||
    (raw.total_refunded_amount != null && refundedCents === undefined)
  ) {
    return Effect.fail(new InvalidMercadoPagoResponse({ operation: "order" }));
  }
  const updatedAt = Date.parse(raw.last_updated_date ?? raw.created_date ?? "");
  // A chargeback may be in dispute, covered, or affect only one part of
  // a split payment. Require evidence of a settled debit for every cent.
  const payments = raw.transactions?.payments;
  const fullChargeback =
    raw.status === "charged_back" &&
    raw.status_detail === "settled" &&
    !!payments?.length &&
    payments.every(
      (part) =>
        part.status === "charged_back" &&
        part.status_detail === "settled" &&
        part.amount != null,
    ) &&
    payments.reduce((sum, part) => sum + (cents(part.amount!) ?? NaN), 0) === amountCents;
  const checkout: StoreCheckout = {
    id,
    status: raw.status,
    statusDetail: raw.status_detail ?? undefined,
    amountCents,
    ...(fullChargeback ? { fullChargeback } : {}),
    currency: raw.currency,
    paidCents,
    refundedCents,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
  return Effect.succeed({ checkout, reference: raw.external_reference ?? "" });
}

/** Only the aggregate order can authorize a sale, even with several transactions. */
export function getCheckout(accessToken: string, id: string) {
  if (!isCheckoutId(id))
    return Effect.fail(new InvalidMercadoPagoResponse({ operation: "order" }));
  return call("order", RawOrder, accessToken, `/v1/orders/${id}`).pipe(
    Effect.flatMap((raw) => decodeOrder(id, raw)),
  );
}

/** Full refunds and cancellations use a bodyless POST. Always read the order back. */
export function changeCheckout(
  accessToken: string,
  id: string,
  operation: "cancel" | "refund",
  idempotencyKey: string,
) {
  if (!isCheckoutId(id)) return Effect.fail(new InvalidMercadoPagoResponse({ operation }));
  return call(operation, Schema.Unknown, accessToken, `/v1/orders/${id}/${operation}`, {
    idempotencyKey,
  }).pipe(
    Effect.catchTags({
      MercadoPagoError: (error) => {
        const done =
          operation === "cancel"
            ? error.code === "order_already_canceled"
            : error.code === "order_already_refunded" ||
              error.code === "order_refund_already_in_process";
        return done ? Effect.void : Effect.fail(error);
      },
    }),
    Effect.asVoid,
  );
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
  if (!ts || !/^\d{1,16}$/.test(ts) || !hash || !/^[a-fA-F0-9]{64}$/.test(hash)) return false;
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
