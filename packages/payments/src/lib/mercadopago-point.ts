import {
  type PaymentInfo,
  type TerminalPaymentStatus,
} from "./terminal-payment";

/**
 * Minimal client for the Mercado Pago Orders API in its "point" flavour: the
 * server creates an order, the paired Point Smart terminal pulls it and shows
 * the amount, the customer pays by card or QR on the device, and the outcome
 * comes back through the `orders` webhook topic or a GET on the order.
 *
 * Only plain fetch, so it runs in the TanStack Start server (and would in a
 * Convex action). Amounts are strings with two decimals on the wire; the
 * caller works in integer cents.
 */

export const MERCADOPAGO_API_URL = "https://api.mercadopago.com";

/** Virtual terminal of the sandbox; pairs with an application's test token. */
export const SANDBOX_TERMINAL_ID = "NEWLAND_N950__SBX0000001";

export type PointOrderStatus =
  | "created"
  | "at_terminal"
  | "processed"
  | "canceled"
  | "failed"
  | "expired"
  | "action_required"
  | "refunded";

export interface PointOrderPayment {
  id?: string;
  amount?: string;
  paid_amount?: string;
  status?: string;
  status_detail?: string;
  payment_method?: {
    id?: string;
    type?: string;
    installments?: number;
  };
  /** Acquirer authorization code. */
  reference?: { id?: string };
  reference_id?: string;
  card?: { first_digits?: string; last_digits?: string };
}

export interface PointOrder {
  id: string;
  type?: string;
  status: PointOrderStatus | string;
  status_detail?: string;
  external_reference?: string;
  total_amount?: string;
  total_paid_amount?: string;
  transactions?: { payments?: PointOrderPayment[] };
  config?: {
    point?: { terminal_id?: string; ticket_number?: string };
  };
}

export type TerminalOperatingMode = "PDV" | "STANDALONE" | "UNDEFINED";

export interface PointTerminal {
  /** "<type>__<serial>", e.g. NEWLAND_N950__N950NCB801293324. */
  id: string;
  pos_id?: string;
  store_id?: string;
  external_pos_id?: string;
  operating_mode: TerminalOperatingMode;
}

export interface CreatePointOrderInput {
  /**
   * Our id for the charge. Sent as `external_reference` (echoed back by the
   * webhook) and as `X-Idempotency-Key`, so a retried create never queues a
   * second order on the device. ≤ 64 chars of [A-Za-z0-9_-].
   */
  reference: string;
  amountCents: number;
  terminalId: string;
  /** Whether the terminal prints its own voucher; off when the app prints. */
  printOnTerminal: boolean;
  /** ISO 8601 duration between PT30S and PT3H; Mercado Pago defaults to 15 min. */
  expiration?: string;
  description?: string;
}

/** An error answered by the Mercado Pago API, with its machine-readable code. */
export class MercadoPagoApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.name = "MercadoPagoApiError";
    this.status = status;
    this.code = code;
  }
}

/** Human explanations for the errors a cashier can actually act on. */
const ERROR_MESSAGES: Record<string, string> = {
  already_queued_order_for_terminal:
    "La terminal ya tiene un cobro pendiente. Completalo o cancelalo en el dispositivo antes de enviar otro.",
  forbidden_checking_terminal_owner:
    "La terminal no pertenece a la cuenta de Mercado Pago del token configurado.",
  idempotency_key_already_used:
    "Este cobro ya fue enviado a Mercado Pago; actualizá el estado en lugar de reenviarlo.",
};

interface ErrorBody {
  errors?: { code?: string; message?: string }[];
  error?: string;
  message?: string;
  status?: number;
}

function errorFromBody(status: number, body: unknown): MercadoPagoApiError {
  const parsed = (body ?? {}) as ErrorBody;
  const first = parsed.errors?.[0];
  const code = first?.code ?? parsed.error;
  if (status === 401) {
    return new MercadoPagoApiError(
      status,
      code,
      "Mercado Pago rechazó el token de acceso. Revisalo en Configuración.",
    );
  }
  const known = code ? ERROR_MESSAGES[code] : undefined;
  const detail = first?.message ?? parsed.message;
  return new MercadoPagoApiError(
    status,
    code,
    known ??
      `Mercado Pago respondió ${status}${code ? ` (${code})` : ""}${detail ? `: ${detail}` : ""}.`,
  );
}

/** "1500.00" for 150000 cents; the Orders API wants a two-decimal string. */
export function formatOrderAmount(amountCents: number): string {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error("El importe debe ser un entero positivo en centavos.");
  }
  const pesos = Math.floor(amountCents / 100);
  const cents = amountCents % 100;
  return `${pesos}.${String(cents).padStart(2, "0")}`;
}

/** Orders API status → the app's vendor-agnostic status. */
export function mapOrderStatus(status: string): TerminalPaymentStatus {
  switch (status) {
    case "processed":
      return "approved";
    case "canceled":
      return "canceled";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
    case "action_required":
      return "action_required";
    case "refunded":
      return "refunded";
    default:
      // created / at_terminal (and anything new) still await the customer.
      return "pending";
  }
}

/** The card / wallet facts of an order's payment, when it carries any. */
export function paymentInfoFromOrder(order: PointOrder): PaymentInfo {
  const payment = order.transactions?.payments?.[0];
  const info: PaymentInfo = {
    provider: "mercadopago_point",
    orderId: order.id,
  };
  if (!payment) return info;
  if (payment.payment_method?.id) info.methodId = payment.payment_method.id;
  if (payment.payment_method?.type) {
    info.methodType = payment.payment_method.type;
  }
  if (typeof payment.payment_method?.installments === "number") {
    info.installments = payment.payment_method.installments;
  }
  const authorization = payment.reference?.id ?? payment.reference_id;
  if (authorization) info.authorizationCode = authorization;
  if (payment.card?.last_digits) info.lastFourDigits = payment.card.last_digits;
  return info;
}

/** How long a call to Mercado Pago may take before it is abandoned. */
export const DEFAULT_TIMEOUT_MS = 15_000;

export interface PointClientOptions {
  accessToken: string;
  /** Overridable for tests. */
  fetch?: typeof fetch;
  baseUrl?: string;
  /**
   * Milliseconds before a call is aborted. The register waits on these calls
   * inside a server function, so a Mercado Pago outage must turn into an
   * error the cashier sees rather than a request that hangs.
   */
  timeoutMs?: number;
}

export interface PointClient {
  createOrder(input: CreatePointOrderInput): Promise<PointOrder>;
  getOrder(orderId: string): Promise<PointOrder>;
  /** Only while the order is `created`; once on the device it is cancelled there. */
  cancelOrder(orderId: string): Promise<PointOrder>;
  listTerminals(): Promise<PointTerminal[]>;
  /**
   * PDV is the integrated mode in which the device only shows orders the app
   * sends (the cashier can no longer type amounts on it). The device must be
   * restarted afterwards.
   */
  setOperatingMode(
    terminalId: string,
    mode: "PDV" | "STANDALONE",
  ): Promise<PointTerminal[]>;
  /**
   * Sandbox only: makes the virtual terminal resolve an order without a
   * physical device, so the whole flow can be exercised end to end.
   */
  simulateOrderEvent(
    orderId: string,
    event: {
      status: "processed" | "failed" | "canceled" | "expired" | "action_required";
      paymentMethodType?: "credit_card" | "debit_card" | "qr";
      paymentMethodId?: string;
      installments?: number;
    },
  ): Promise<unknown>;
}

export function createPointClient(options: PointClientOptions): PointClient {
  const doFetch = options.fetch ?? fetch;
  const baseUrl = options.baseUrl ?? MERCADOPAGO_API_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    // One deadline for the whole exchange: a response whose headers arrive
    // but whose body then stalls is abandoned like one that never answers.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${options.accessToken}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: abort.signal,
      });
      text = await response.text();
    } catch (error) {
      if (abort.signal.aborted) {
        throw new Error(
          `Mercado Pago no respondió en ${Math.round(timeoutMs / 1000)} s.`,
          { cause: error },
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    if (!response.ok) throw errorFromBody(response.status, json ?? text);
    return json as T;
  }

  return {
    createOrder(input) {
      return call<PointOrder>(
        "POST",
        "/v1/orders",
        {
          type: "point",
          external_reference: input.reference,
          ...(input.expiration ? { expiration_time: input.expiration } : {}),
          ...(input.description ? { description: input.description } : {}),
          transactions: {
            payments: [{ amount: formatOrderAmount(input.amountCents) }],
          },
          config: {
            point: {
              terminal_id: input.terminalId,
              // Omitted, the terminal prints its own voucher (the default).
              ...(input.printOnTerminal ? {} : { print_on_terminal: "no_ticket" }),
            },
          },
        },
        { "X-Idempotency-Key": input.reference },
      );
    },
    getOrder(orderId) {
      return call<PointOrder>("GET", `/v1/orders/${encodeURIComponent(orderId)}`);
    },
    cancelOrder(orderId) {
      return call<PointOrder>(
        "POST",
        `/v1/orders/${encodeURIComponent(orderId)}/cancel`,
        undefined,
        { "X-Idempotency-Key": `${orderId}-cancel` },
      );
    },
    async listTerminals() {
      const result = await call<{ data?: { terminals?: PointTerminal[] } }>(
        "GET",
        "/terminals/v1/list?limit=50&offset=0",
      );
      return result.data?.terminals ?? [];
    },
    async setOperatingMode(terminalId, mode) {
      const result = await call<{ terminals?: PointTerminal[] }>(
        "PATCH",
        "/terminals/v1/setup",
        { terminals: [{ id: terminalId, operating_mode: mode }] },
      );
      return result.terminals ?? [];
    },
    simulateOrderEvent(orderId, event) {
      return call(
        "POST",
        `/v1/orders/${encodeURIComponent(orderId)}/events`,
        {
          status: event.status,
          ...(event.paymentMethodType
            ? { payment_method_type: event.paymentMethodType }
            : {}),
          ...(event.paymentMethodId
            ? { payment_method_id: event.paymentMethodId }
            : {}),
          ...(event.installments ? { installments: event.installments } : {}),
        },
        { "X-Idempotency-Key": crypto.randomUUID() },
      );
    },
  };
}
