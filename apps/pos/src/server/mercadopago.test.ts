import { createHmac } from "node:crypto";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { describe, expect, it, vi } from "vitest";
import {
  changeCheckout,
  checkoutBody,
  createCheckout,
  getCheckout,
  runMercadoPago,
  isTestAccount,
  isValidWebhookSignature,
  statementDescriptor,
} from "./mercadopago.ts";

describe("isTestAccount", () => {
  it("tells a test token by its account, since it starts with APP_USR- too", () => {
    expect(isTestAccount("APP_USR-123", { tags: ["test_user", "normal"] })).toBe(true);
    expect(isTestAccount("APP_USR-123", { tags: ["normal"] })).toBe(false);
  });

  it("takes an account without tags as a production one", () => {
    expect(isTestAccount("APP_USR-123", {})).toBe(false);
  });

  it("takes the older TEST- credentials as test ones", () => {
    expect(isTestAccount("TEST-123", { tags: ["normal"] })).toBe(true);
  });
});

const input = {
  orderId: "order123",
  storeName: "Almacén Don Pepe",
  lines: [
    { name: "Galletitas", quantity: 3, totalCents: 1_001 },
    { name: "Leche", quantity: 1, totalCents: 0 },
    { name: "Yerba", quantity: 1, totalCents: 450_050 },
  ],
  buyer: { name: "Ana Pérez", email: "ana@example.com", phone: "+54 9 11 5555-1234" },
  returnUrl: "https://pos.sur.uno/store/demo/order/order123?token=t",
  durationMs: 29 * 60_000 + 55_000,
};

describe("checkoutBody", () => {
  it("keeps promotion totals in exact cents and excludes delayed cash vouchers", () => {
    expect(checkoutBody(input)).toStrictEqual({
      type: "online",
      processing_mode: "manual",
      external_reference: "order123",
      expiration_time: "PT29M",
      total_amount: "4510.51",
      items: [
        { external_code: "1", title: "Galletitas × 3", quantity: 1, unit_price: "10.01" },
        { external_code: "3", title: "Yerba", quantity: 1, unit_price: "4500.50" },
      ],
      payer: {
        first_name: "Ana",
        last_name: "Pérez",
        email: input.buyer.email,
        phone: { number: "5491155551234" },
      },
      config: {
        statement_descriptor: "Almacen Don P",
        payment_method: { not_allowed_types: ["ticket"] },
        online: {
          success_url: input.returnUrl,
          pending_url: input.returnUrl,
          failure_url: input.returnUrl,
          auto_return: "approved",
        },
      },
    });
  });

  it("leaves auto-return out on localhost", () => {
    expect(
      checkoutBody({ ...input, returnUrl: "http://localhost:4001" }).config.online,
    ).not.toHaveProperty("auto_return");
  });
});

describe("statementDescriptor", () => {
  it("keeps plain letters, digits and spaces, up to 13 characters", () => {
    expect(statementDescriptor("Kiosco 24hs")).toBe("Kiosco 24hs");
    expect(statementDescriptor("  Ñandú & Cía.  ")).toBe("Nandu Cia");
    expect(statementDescriptor("Almacén Don Pepe")).toBe("Almacen Don P");
    expect(statementDescriptor("Supermercado Central")).toBe("Supermercado");
  });

  it("is undefined when the name has nothing printable", () => {
    expect(statementDescriptor("")).toBeUndefined();
    expect(statementDescriptor("★ ★")).toBeUndefined();
  });
});

describe("isValidWebhookSignature", () => {
  const secret = "webhook-secret";
  function sign(manifest: string) {
    return createHmac("sha256", secret).update(manifest).digest("hex");
  }

  it("accepts the HMAC of id, request id and timestamp", () => {
    const v1 = sign("id:123456;request-id:req-1;ts:1742505638683;");
    expect(
      isValidWebhookSignature({
        xSignature: `ts=1742505638683,v1=${v1}`,
        xRequestId: "req-1",
        dataId: "123456",
        secret,
      }),
    ).toBe(true);
  });

  it("lowercases an alphanumeric id and leaves out a missing request id", () => {
    const v1 = sign("id:abc;ts:100;");
    expect(
      isValidWebhookSignature({
        xSignature: `ts=100, v1=${v1}`,
        xRequestId: null,
        dataId: "ABC",
        secret,
      }),
    ).toBe(true);
  });

  it("refuses a wrong secret, a tampered id or a malformed header", () => {
    const v1 = sign("id:123456;request-id:req-1;ts:100;");
    const base = {
      xSignature: `ts=100,v1=${v1}`,
      xRequestId: "req-1",
      dataId: "123456",
      secret,
    };
    expect(isValidWebhookSignature({ ...base, secret: "other" })).toBe(false);
    expect(isValidWebhookSignature({ ...base, dataId: "123457" })).toBe(false);
    expect(isValidWebhookSignature({ ...base, xSignature: `v1=${v1}` })).toBe(false);
    expect(isValidWebhookSignature({ ...base, xSignature: null })).toBe(false);
    expect(isValidWebhookSignature({ ...base, xSignature: "ts=100,v1=zz" })).toBe(false);
  });
});

describe("Mercado Pago HTTP client", () => {
  const id = "ORDTST01KS5AJ6HTK2HRQ3XJ3C2JCKP9";
  const paid = {
    id,
    status: "processed",
    status_detail: "accredited",
    total_amount: "10.50",
    total_paid_amount: "10.50",
    currency: "ARS",
    external_reference: "order1",
    last_updated_date: "2026-12-17T01:58:51.498000245Z",
  };

  function responses(...replies: Response[]) {
    return vi.fn<typeof fetch>(async () => {
      const reply = replies.shift();
      if (!reply) throw new Error("Unexpected HTTP request");
      return reply;
    });
  }

  it("aborts a stalled payment request at the deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => {}));
      const result = runMercadoPago(
        getCheckout("secret", id).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
      );
      const rejected = expect(result).rejects.toMatchObject({ _tag: "TimeoutError" });
      await vi.advanceTimersByTimeAsync(14_999);
      const signal = fetch.mock.calls[0]?.[1]?.signal;
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens an order with a stable idempotency key and decodes its checkout URL", async () => {
    const url = "https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=" + id;
    const fetch = responses(Response.json({ id, checkout_url: url }));
    const result = await runMercadoPago(
      createCheckout("secret", input, "attempt").pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
    expect(result).toEqual({ id, url });
    const [endpoint, request] = fetch.mock.calls[0]!;
    expect(String(endpoint)).toBe("https://api.mercadopago.com/v1/orders");
    expect(request?.method).toBe("POST");
    expect(new Headers(request?.headers).get("x-idempotency-key")).toBe("attempt");
  });

  it.each([
    { id: "invalid", checkout_url: "https://example.org" },
    { id, checkout_url: "javascript:alert(1)" },
    { id, checkout_url: "" },
    { id, init_point: "https://example.org" },
  ])("rejects an unusable checkout %j", async (raw) => {
    const result = runMercadoPago(
      createCheckout("secret", input, "attempt").pipe(
        Effect.provideService(FetchHttpClient.Fetch, responses(Response.json(raw))),
      ),
    );
    await expect(result).rejects.toMatchObject({ _tag: "InvalidMercadoPagoResponse" });
  });

  it("reads a single aggregate result for a split payment, with provider time", async () => {
    const fetch = responses(
      Response.json({
        ...paid,
        transactions: { payments: [{ amount: "4.00" }, { amount: "6.50" }] },
      }),
    );
    const result = await runMercadoPago(
      getCheckout("secret", id).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
    );
    expect(result).toMatchObject({
      reference: "order1",
      checkout: {
        id,
        status: "processed",
        statusDetail: "accredited",
        currency: "ARS",
        amountCents: 1050,
        paidCents: 1050,
        updatedAt: Date.parse("2026-12-17T01:58:51.498Z"),
      },
    });
    expect(String(fetch.mock.calls[0]![0])).toBe(`https://api.mercadopago.com/v1/orders/${id}`);
  });

  it.each([
    { id: id + "X" },
    { total_amount: "10.501" },
    { total_amount: "1e1" },
    { total_amount: "NaN" },
    { total_paid_amount: "100.001" },
    { total_refunded_amount: "-3" },
  ])("rejects invalid or mismatched order data %j", async (invalid) => {
    const result = runMercadoPago(
      getCheckout("secret", id).pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          responses(Response.json({ ...paid, ...invalid })),
        ),
      ),
    );
    await expect(result).rejects.toMatchObject({ _tag: "InvalidMercadoPagoResponse" });
  });

  it.each(["refund", "cancel"] as const)(
    "sends a bodyless %s and accepts an already completed operation",
    async (operation) => {
      const code = operation === "refund" ? "order_already_refunded" : "order_already_canceled";
      const fetch = responses(
        new Response(null, { status: 204 }),
        Response.json({ errors: [{ code }] }, { status: 409 }),
        Response.json({ errors: [{ code: "other" }] }, { status: 429 }),
      );
      const send = () =>
        runMercadoPago(
          changeCheckout("secret", id, operation, "key").pipe(
            Effect.provideService(FetchHttpClient.Fetch, fetch),
          ),
        );
      await send();
      await send();
      await expect(send()).rejects.toMatchObject({ status: 429, retryable: true });
      for (const [url, init] of fetch.mock.calls) {
        expect(String(url)).toBe(`https://api.mercadopago.com/v1/orders/${id}/${operation}`);
        expect(init?.method).toBe("POST");
        expect(init?.body).toBeUndefined();
        expect(new Headers(init?.headers).get("x-idempotency-key")).toBe("key");
      }
    },
  );
});
