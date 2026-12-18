import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hmacSha256Hex,
  isValidRebillSignature,
  readRebillNotification,
} from "./rebill-webhook.ts";

const SECRET = "whsec_7b3f9a1c0d5e82f46a9c3b7d1e0f5a8c2b6d4e9f1a3c7b5d8e0f2a4c6b9d1e3f";

describe("isValidRebillSignature", () => {
  const body = '{"data":{"id":"sub_1"},"webhook":{"logId":"we_log_1"}}';
  // Rebill's own sample: createHmac('sha256', secret).update(rawBody).
  const signature = createHmac("sha256", SECRET).update(body).digest("hex");

  it("matches Node's HMAC, which is what Rebill's sample verifies with", async () => {
    expect(await hmacSha256Hex(SECRET, body)).toBe(signature);
  });

  it("accepts the digest of the body as it arrived", async () => {
    expect(await isValidRebillSignature(body, signature, SECRET)).toBe(true);
    expect(await isValidRebillSignature(body, signature.toUpperCase(), SECRET)).toBe(true);
  });

  it("rejects a body that changed, another secret and a missing header", async () => {
    expect(await isValidRebillSignature(`${body} `, signature, SECRET)).toBe(false);
    expect(await isValidRebillSignature(body, signature, "whsec_other")).toBe(false);
    expect(await isValidRebillSignature(body, null, SECRET)).toBe(false);
    expect(await isValidRebillSignature(body, "", SECRET)).toBe(false);
  });
});

describe("readRebillNotification", () => {
  const webhook = (event: string) => ({ id: "we_1", event, url: "https://x", logId: "we_log_1" });

  it("finds the subscription and the payment link of a first payment", () => {
    expect(
      readRebillNotification({
        data: {
          payment: { id: "pay_1", status: "approved", metadata: { paymentLinkId: "pl_1" } },
          paymentLinkId: "pl_1",
          planId: "pln_1",
          subscriptionId: "sub_1",
        },
        webhook: webhook("payment.created"),
      }),
    ).toEqual({
      logId: "we_log_1",
      event: "payment.created",
      subscriptionId: "sub_1",
      paymentLinkId: "pl_1",
    });
  });

  it("leaves metadata-only links for payment verification", () => {
    expect(
      readRebillNotification({
        data: { payment: { metadata: { paymentLinkId: "pl_2" } }, subscriptionId: "sub_1" },
        webhook: webhook("payment.created"),
      }),
    ).toEqual({ logId: "we_log_1", event: "payment.created", subscriptionId: "sub_1" });
  });

  it("reads a one-time payment, which has no subscription", () => {
    expect(
      readRebillNotification({
        data: { payment: { id: "pay_1" }, subscriptionId: null },
        webhook: webhook("payment.created"),
      }),
    ).toEqual({ logId: "we_log_1", event: "payment.created" });
  });

  it("finds the subscription where each subscription event keeps it", () => {
    expect(
      readRebillNotification({
        data: { subscription: { id: "sub_1", status: "active" } },
        webhook: webhook("subscription.created"),
      })?.subscriptionId,
    ).toBe("sub_1");
    for (const event of ["subscription.updated", "subscription.renewal_soon"]) {
      expect(
        readRebillNotification({ data: { id: "sub_2" }, webhook: webhook(event) })
          ?.subscriptionId,
      ).toBe("sub_2");
    }
  });

  it("does not mistake the payment of a payment.updated for a subscription", () => {
    expect(
      readRebillNotification({
        data: { id: "pay_1", status: "refunded" },
        webhook: webhook("payment.updated"),
      }),
    ).toEqual({ logId: "we_log_1", event: "payment.updated" });
  });

  it("rejects what is not a delivery", () => {
    expect(readRebillNotification(null)).toBeUndefined();
    expect(readRebillNotification({ data: {} })).toBeUndefined();
    expect(readRebillNotification({ webhook: { event: "payment.created" } })).toBeUndefined();
  });
});
