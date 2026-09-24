import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hmacSha256Hex,
  parseOrderNotification,
  parseSignatureHeader,
  readOrderWebhook,
  signatureManifest,
  verifyWebhookSignature,
} from "./mercadopago-webhook";

const SECRET = "test-webhook-secret";

function sign(manifest: string): string {
  return createHmac("sha256", SECRET).update(manifest).digest("hex");
}

describe("signatureManifest", () => {
  it("follows Mercado Pago's template with a lowercased alphanumeric id", () => {
    expect(
      signatureManifest({
        dataId: "ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D",
        requestId: "req-1",
        ts: "1704908010",
      }),
    ).toBe("id:ord01jyh1z1yjn4hz8j3q0rb3yp6d;request-id:req-1;ts:1704908010;");
  });

  it("omits the parts that are missing", () => {
    expect(signatureManifest({ ts: "1" })).toBe("ts:1;");
    expect(signatureManifest({ requestId: "r", ts: "1" })).toBe(
      "request-id:r;ts:1;",
    );
  });

  it("leaves ids with other characters untouched", () => {
    expect(signatureManifest({ dataId: "abc-DEF", ts: "1" })).toBe(
      "id:abc-DEF;ts:1;",
    );
  });
});

describe("parseSignatureHeader", () => {
  it("reads ts and v1 regardless of spacing", () => {
    expect(parseSignatureHeader("ts=1704908010, v1=abc")).toEqual({
      ts: "1704908010",
      v1: "abc",
    });
  });
  it("rejects incomplete headers", () => {
    expect(parseSignatureHeader("ts=1")).toBeUndefined();
    expect(parseSignatureHeader(null)).toBeUndefined();
  });
});

/** The clock at which the fixtures below were "sent" (ts=1704908010). */
const SENT = { now: 1704908010 * 1000 };

describe("verifyWebhookSignature", () => {
  it("matches Node's HMAC for the same manifest", async () => {
    const manifest = signatureManifest({ dataId: "ord1", requestId: "r", ts: "9" });
    expect(await hmacSha256Hex(SECRET, manifest)).toBe(sign(manifest));
  });

  it("accepts a correctly signed delivery and rejects a tampered one", async () => {
    const ts = "1704908010";
    const v1 = sign(
      signatureManifest({ dataId: "ORD1", requestId: "req-1", ts }),
    );
    const input = {
      signatureHeader: `ts=${ts},v1=${v1}`,
      requestId: "req-1",
      dataId: "ORD1",
      secret: SECRET,
    };
    expect(await verifyWebhookSignature(input, SENT)).toBe(true);
    expect(
      await verifyWebhookSignature({ ...input, dataId: "ORD2" }, SENT),
    ).toBe(false);
    expect(
      await verifyWebhookSignature({ ...input, secret: "other" }, SENT),
    ).toBe(false);
    expect(
      await verifyWebhookSignature(
        { ...input, signatureHeader: undefined },
        SENT,
      ),
    ).toBe(false);
  });

  it("rejects a delivery outside the freshness window, even if signed", async () => {
    const ts = "1704908010";
    const v1 = sign(signatureManifest({ dataId: "ORD1", requestId: "req-1", ts }));
    const input = {
      signatureHeader: `ts=${ts},v1=${v1}`,
      requestId: "req-1",
      dataId: "ORD1",
      secret: SECRET,
    };
    const late = { now: SENT.now + 5 * 60 * 1000 + 1 };
    expect(await verifyWebhookSignature(input, late)).toBe(false);
    // A replay a year later, with the default clock, is refused too.
    expect(await verifyWebhookSignature(input)).toBe(false);
    // The window is symmetric and configurable.
    expect(
      await verifyWebhookSignature(input, { ...late, toleranceMs: 10 * 60 * 1000 }),
    ).toBe(true);
    expect(
      await verifyWebhookSignature(input, { now: SENT.now - 60 * 1000 }),
    ).toBe(true);
  });

  it("accepts a ts given in milliseconds", async () => {
    const ts = String(SENT.now);
    const v1 = sign(signatureManifest({ dataId: "ORD1", requestId: "req-1", ts }));
    expect(
      await verifyWebhookSignature(
        {
          signatureHeader: `ts=${ts},v1=${v1}`,
          requestId: "req-1",
          dataId: "ORD1",
          secret: SECRET,
        },
        SENT,
      ),
    ).toBe(true);
  });
});

const processedBody = {
  action: "order.processed",
  api_version: "v1",
  application_id: "123456",
  data: {
    external_reference: "ext_ref_1235",
    id: "ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D",
    status: "processed",
    status_detail: "accredited",
    total_paid_amount: "120",
    transactions: {
      payments: [
        {
          amount: "120",
          id: "PAY01K22Y503EJ8JHGF64KGY1PZ2B",
          paid_amount: "120",
          payment_method: { id: "debvisa", installments: 1, type: "debit_card" },
          reference: { id: "123456789980" },
          status: "processed",
          status_detail: "accredited",
        },
      ],
    },
  },
  type: "order",
  user_id: "123456",
};

describe("parseOrderNotification", () => {
  it("maps the documented order.processed body", () => {
    expect(parseOrderNotification(processedBody)).toEqual({
      orderId: "ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D",
      action: "order.processed",
      externalReference: "ext_ref_1235",
      status: "approved",
      statusDetail: "accredited",
      payment: {
        provider: "mercadopago_point",
        orderId: "ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D",
        methodId: "debvisa",
        methodType: "debit_card",
        installments: 1,
        authorizationCode: "123456789980",
      },
    });
  });

  it("derives the status from the action when data.status is missing", () => {
    expect(
      parseOrderNotification({
        action: "order.expired",
        type: "order",
        data: { id: "ORD9" },
      })?.status,
    ).toBe("expired");
  });

  it("ignores other topics and malformed bodies", () => {
    expect(
      parseOrderNotification({ type: "payment", data: { id: "123" } }),
    ).toBeUndefined();
    expect(parseOrderNotification({ type: "order" })).toBeUndefined();
    expect(parseOrderNotification("nope")).toBeUndefined();
  });
});

describe("readOrderWebhook", () => {
  function delivery(body: unknown, overrides: { dataId?: string; secret?: string } = {}) {
    const ts = "1704908010";
    const dataId = overrides.dataId ?? "ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D";
    const v1 = createHmac("sha256", overrides.secret ?? SECRET)
      .update(signatureManifest({ dataId, requestId: "req-1", ts }))
      .digest("hex");
    return new Request(
      `https://example.convex.site/webhooks/mercadopago?data.id=${dataId}&type=order`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature": `ts=${ts},v1=${v1}`,
          "x-request-id": "req-1",
        },
        body: JSON.stringify(body),
      },
    );
  }

  it("returns the notification for a valid delivery", async () => {
    const result = await readOrderWebhook(delivery(processedBody), SECRET, SENT);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.notification?.orderId).toBe("ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D");
      expect(result.notification?.status).toBe("approved");
    }
  });

  it("refuses a delivery signed with another secret", async () => {
    const result = await readOrderWebhook(
      delivery(processedBody, { secret: "other" }),
      SECRET,
      SENT,
    );
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses a stale delivery", async () => {
    const result = await readOrderWebhook(delivery(processedBody), SECRET, {
      now: SENT.now + 60 * 60 * 1000,
    });
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses a body that is not JSON", async () => {
    const request = new Request("https://example.convex.site/webhooks/mercadopago", {
      method: "POST",
      body: "not json",
    });
    expect(await readOrderWebhook(request, SECRET)).toMatchObject({
      ok: false,
      status: 400,
    });
  });
});
