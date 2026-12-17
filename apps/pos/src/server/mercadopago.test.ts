import { createHmac } from "node:crypto";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { describe, expect, it, vi } from "vitest";
import {
  buenosAiresIso,
  getPayment,
  refundAndReconcile,
  runMercadoPago,
  isTestAccount,
  isValidWebhookSignature,
  paymentsToRecord,
  preferenceBody,
  statementDescriptor,
  storePayment,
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

describe("preferenceBody", () => {
  const input = {
    orderId: "order123",
    storeName: "Almacén Don Pepe",
    lines: [
      { name: "Galletitas", quantity: 3, totalCents: 1_001 },
      { name: "Yerba", quantity: 1, totalCents: 450_050 },
    ],
    buyer: { name: "Ana Pérez", email: "ana@example.com", phone: "+54 9 11 5555-1234" },
    returnUrl: "https://pos.example/store/demo/order/order123?token=t",
    notificationUrl: "https://pos.example/api/mercadopago/webhook?store=s1",
    expiresAt: new Date("2026-10-09T15:00:00.000Z"),
  };

  it("charges each line as one item of its whole amount, adding up to the order", () => {
    const body = preferenceBody(input);
    expect(body.items).toEqual([
      {
        id: "1",
        title: "Galletitas × 3",
        quantity: 1,
        unit_price: 10.01,
        currency_id: "ARS",
      },
      { id: "2", title: "Yerba", quantity: 1, unit_price: 4500.5, currency_id: "ARS" },
    ]);
    const cents = body.items.reduce((sum, item) => sum + Math.round(item.unit_price * 100), 0);
    expect(cents).toBe(451_051);
    expect(body.external_reference).toBe("order123");
    expect(body.expiration_date_to).toBe("2026-10-09T12:00:00.000-03:00");
  });

  it("sends the buyer's phone digits and the store's name for the card statement", () => {
    const body = preferenceBody(input);
    expect(body.payer).toEqual({
      name: "Ana Pérez",
      email: "ana@example.com",
      phone: { number: "5491155551234" },
    });
    expect(body.statement_descriptor).toBe("Almacen Don P");
    expect(preferenceBody({ ...input, storeName: "★★" })).not.toHaveProperty(
      "statement_descriptor",
    );
  });

  it("returns automatically and notifies only over HTTPS", () => {
    expect(preferenceBody(input)).toMatchObject({
      auto_return: "approved",
      notification_url: input.notificationUrl,
    });
    const local = preferenceBody({
      ...input,
      returnUrl: "http://localhost:4001/store/demo/order/order123?token=t",
      notificationUrl: undefined,
    });
    expect(local).not.toHaveProperty("auto_return");
    expect(local).not.toHaveProperty("notification_url");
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

describe("buenosAiresIso", () => {
  it("writes the instant in UTC−3", () => {
    expect(buenosAiresIso(new Date("2026-01-01T02:30:00.000Z"))).toBe(
      "2025-12-31T23:30:00.000-03:00",
    );
  });
});

describe("storePayment", () => {
  it("keeps what was refunded of a payment, in cents", () => {
    expect(
      storePayment({
        id: 987,
        status: "approved",
        status_detail: "partially_refunded",
        transaction_amount: 4510.51,
        transaction_amount_refunded: 1000.1,
        currency_id: "ARS",
      }),
    ).toMatchObject({ amountCents: 451_051, refundedCents: 100_010 });
  });

  it("keeps the amount in exact cents", () => {
    expect(
      storePayment({
        id: 987,
        status: "approved",
        status_detail: "accredited",
        transaction_amount: 4510.51,
        currency_id: "ARS",
      }),
    ).toEqual({
      id: "987",
      status: "approved",
      statusDetail: "accredited",
      amountCents: 451_051,
      currency: "ARS",
    });
  });
});

describe("paymentsToRecord", () => {
  const rejected = {
    id: 1,
    status: "rejected",
    transaction_amount: 10,
    currency_id: "ARS",
    date_created: "2026-10-07T10:00:00.000-03:00",
  };
  const pending = {
    ...rejected,
    id: 2,
    status: "in_process",
    date_created: "2026-10-07T11:00:00.000-03:00",
  };
  const approved = {
    ...rejected,
    id: 3,
    status: "approved",
    date_created: "2026-10-07T09:00:00.000-03:00",
  };
  const approvedAgain = { ...approved, id: 4, date_created: "2026-10-07T12:00:00.000-03:00" };

  it("keeps every payment that took money, oldest first", () => {
    const refunded = {
      ...approved,
      id: 5,
      status: "refunded",
      date_created: "2026-10-07T08:00:00.000-03:00",
    };
    expect(
      paymentsToRecord([approvedAgain, rejected, pending, approved, refunded]).map(
        (payment) => payment.id,
      ),
    ).toEqual([5, 3, 4]);
  });

  it("keeps only the latest attempt when none is approved", () => {
    expect(paymentsToRecord([rejected, pending]).map((payment) => payment.id)).toEqual([2]);
    expect(paymentsToRecord([])).toEqual([]);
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
  const paid = {
    id: 987,
    status: "approved",
    transaction_amount: 10.5,
    currency_id: "ARS",
    external_reference: "order1",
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
        getPayment("secret", "987").pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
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

  it("accepts only a decoded payment, and maps just a 404 to a missing payment", async () => {
    const fetch = responses(
      Response.json({ ...paid, extra: "private" }),
      Response.json({ ...paid, transaction_amount: "10.5" }),
      new Response(null, { status: 404 }),
      new Response("private content", { status: 401 }),
    );
    const read = () =>
      runMercadoPago(
        getPayment("secret", "987").pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
      );
    await expect(read()).resolves.toEqual(paid);
    await expect(read()).rejects.toMatchObject({ _tag: "InvalidMercadoPagoResponse" });
    await expect(read()).resolves.toBeNull();
    await expect(read()).rejects.toMatchObject({ _tag: "MercadoPagoError", status: 401 });
  });

  function refund(fetch: typeof globalThis.fetch) {
    const record = vi.fn(async () => {});
    const dropRequest = vi.fn(async () => {});
    const result = runMercadoPago(
      refundAndReconcile("secret", "987", "refund-987-abc", { record, dropRequest }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
    return { record, dropRequest, result };
  }

  it("retries only the read and reconciles a refund whose first answer was lost", async () => {
    const refunded = { ...paid, status: "refunded" };
    const fetch = responses(
      new Response(null, { status: 502 }),
      new Response(null, { status: 503 }),
      Response.json(refunded),
    );
    const { record, dropRequest, result } = refund(fetch);
    await expect(result).resolves.toEqual({ status: "refunded" });
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET"]);
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-idempotency-key")).toBe("refund-987-abc");
    expect(headers.get("authorization")).toBe("Bearer secret");
    expect(record).toHaveBeenCalledWith("order1", refunded);
    expect(dropRequest).not.toHaveBeenCalled();
  });

  it.each([400, 500])(
    "drops the refund request only on a definitive refusal (%i)",
    async (status) => {
      const { record, dropRequest, result } = refund(
        responses(new Response(null, { status }), Response.json(paid)),
      );
      await expect(result).rejects.toMatchObject({ _tag: "MercadoPagoError", status });
      expect(record).toHaveBeenCalledWith("order1", paid);
      expect(dropRequest).toHaveBeenCalledTimes(status === 400 ? 1 : 0);
    },
  );

  it("keeps an unconfirmed refund if the payment cannot be read back", async () => {
    const { record, dropRequest, result } = refund(
      responses(Response.json({ id: 111 }), new Response("invalid"), new Response("invalid")),
    );
    await expect(result).rejects.toMatchObject({
      _tag: "InvalidMercadoPagoResponse",
      operation: "payment",
    });
    expect(record).not.toHaveBeenCalled();
    expect(dropRequest).not.toHaveBeenCalled();
  });
});
