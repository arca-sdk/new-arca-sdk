import { describe, expect, it } from "vitest";
import {
  createPointClient,
  formatOrderAmount,
  mapOrderStatus,
  MercadoPagoApiError,
  paymentInfoFromOrder,
} from "./mercadopago-point";

describe("formatOrderAmount", () => {
  it("renders cents as a two-decimal string", () => {
    expect(formatOrderAmount(150000)).toBe("1500.00");
    expect(formatOrderAmount(1)).toBe("0.01");
    expect(formatOrderAmount(1050)).toBe("10.50");
  });

  it("refuses non-positive or fractional cents", () => {
    expect(() => formatOrderAmount(0)).toThrow();
    expect(() => formatOrderAmount(10.5)).toThrow();
  });
});

describe("mapOrderStatus", () => {
  it("maps the Orders API lifecycle onto the app statuses", () => {
    expect(mapOrderStatus("created")).toBe("pending");
    expect(mapOrderStatus("at_terminal")).toBe("pending");
    expect(mapOrderStatus("processed")).toBe("approved");
    expect(mapOrderStatus("failed")).toBe("failed");
    expect(mapOrderStatus("canceled")).toBe("canceled");
    expect(mapOrderStatus("expired")).toBe("expired");
    expect(mapOrderStatus("action_required")).toBe("action_required");
    expect(mapOrderStatus("refunded")).toBe("refunded");
  });

  it("treats a status it does not know as still pending", () => {
    expect(mapOrderStatus("something_new")).toBe("pending");
  });
});

describe("paymentInfoFromOrder", () => {
  it("collects brand, type, installments, authorization and last digits", () => {
    expect(
      paymentInfoFromOrder({
        id: "ORD1",
        status: "processed",
        transactions: {
          payments: [
            {
              payment_method: { id: "debvisa", type: "debit_card", installments: 1 },
              reference: { id: "123456789980" },
              card: { first_digits: "450995", last_digits: "3704" },
            },
          ],
        },
      }),
    ).toEqual({
      provider: "mercadopago_point",
      orderId: "ORD1",
      methodId: "debvisa",
      methodType: "debit_card",
      installments: 1,
      authorizationCode: "123456789980",
      lastFourDigits: "3704",
    });
  });

  it("keeps only the order id when the order carries no payment yet", () => {
    expect(paymentInfoFromOrder({ id: "ORD2", status: "created" })).toEqual({
      provider: "mercadopago_point",
      orderId: "ORD2",
    });
  });
});

function fakeFetch(
  respond: (url: string, init: RequestInit) => { status: number; body: unknown },
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    const { status, body } = respond(url, init ?? {});
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("createPointClient", () => {
  it("abandons a call Mercado Pago never answers", async () => {
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      })) as typeof fetch;
    const client = createPointClient({
      accessToken: "tok",
      fetch: fetchImpl,
      timeoutMs: 20,
    });
    await expect(client.getOrder("ORD1")).rejects.toThrow(
      "Mercado Pago no respondió",
    );
  });

  it("abandons a response whose body never arrives", async () => {
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          // Headers are in, the body stalls: only the abort ends the read.
          init?.signal?.addEventListener("abort", () =>
            controller.error(
              new DOMException("The operation was aborted.", "AbortError"),
            ),
          );
        },
      });
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }) as typeof fetch;
    const client = createPointClient({
      accessToken: "tok",
      fetch: fetchImpl,
      timeoutMs: 20,
    });
    await expect(client.getOrder("ORD1")).rejects.toThrow(
      "Mercado Pago no respondió",
    );
  });

  it("creates a point order with the reference as idempotency key", async () => {
    const { calls, fetchImpl } = fakeFetch(() => ({
      status: 201,
      body: { id: "ORD1", status: "created" },
    }));
    const client = createPointClient({ accessToken: "tok", fetch: fetchImpl });
    const order = await client.createOrder({
      reference: "op-1",
      amountCents: 150000,
      terminalId: "NEWLAND_N950__SBX0000001",
      printOnTerminal: false,
      expiration: "PT10M",
      description: "Venta",
    });
    expect(order.id).toBe("ORD1");
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url).toBe("https://api.mercadopago.com/v1/orders");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok");
    expect(headers["X-Idempotency-Key"]).toBe("op-1");
    expect(JSON.parse(String(init.body))).toEqual({
      type: "point",
      external_reference: "op-1",
      expiration_time: "PT10M",
      description: "Venta",
      transactions: { payments: [{ amount: "1500.00" }] },
      config: {
        point: {
          terminal_id: "NEWLAND_N950__SBX0000001",
          print_on_terminal: "no_ticket",
        },
      },
    });
  });

  it("leaves printing to the terminal's default when asked to print there", async () => {
    const { calls, fetchImpl } = fakeFetch(() => ({
      status: 201,
      body: { id: "ORD1", status: "created" },
    }));
    const client = createPointClient({ accessToken: "tok", fetch: fetchImpl });
    await client.createOrder({
      reference: "op-1",
      amountCents: 100,
      terminalId: "T",
      printOnTerminal: true,
    });
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.config.point).toEqual({ terminal_id: "T" });
  });

  it("explains a terminal that already has an order queued", async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 409,
      body: {
        errors: [
          {
            code: "already_queued_order_for_terminal",
            message: "The terminal already has an order",
          },
        ],
      },
    }));
    const client = createPointClient({ accessToken: "tok", fetch: fetchImpl });
    const attempt = client.createOrder({
      reference: "op-1",
      amountCents: 100,
      terminalId: "T",
      printOnTerminal: false,
    });
    await expect(attempt).rejects.toBeInstanceOf(MercadoPagoApiError);
    await expect(attempt).rejects.toMatchObject({
      status: 409,
      code: "already_queued_order_for_terminal",
      message: expect.stringContaining("ya tiene un cobro pendiente"),
    });
  });

  it("points at the access token on a 401", async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 401,
      body: { message: "invalid token", error: "unauthorized", status: 401 },
    }));
    const client = createPointClient({ accessToken: "bad", fetch: fetchImpl });
    await expect(client.listTerminals()).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining("token de acceso"),
    });
  });

  it("unwraps the terminal list and patches the operating mode", async () => {
    const { calls, fetchImpl } = fakeFetch((url) =>
      url.includes("/terminals/v1/list")
        ? {
            status: 200,
            body: {
              data: { terminals: [{ id: "T1", operating_mode: "STANDALONE" }] },
              paging: { total: 1, offset: 0, limit: 50 },
            },
          }
        : { status: 200, body: { terminals: [{ id: "T1", operating_mode: "PDV" }] } },
    );
    const client = createPointClient({ accessToken: "tok", fetch: fetchImpl });
    expect(await client.listTerminals()).toEqual([
      { id: "T1", operating_mode: "STANDALONE" },
    ]);
    expect(await client.setOperatingMode("T1", "PDV")).toEqual([
      { id: "T1", operating_mode: "PDV" },
    ]);
    expect(calls[1]!.init.method).toBe("PATCH");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({
      terminals: [{ id: "T1", operating_mode: "PDV" }],
    });
  });
});
