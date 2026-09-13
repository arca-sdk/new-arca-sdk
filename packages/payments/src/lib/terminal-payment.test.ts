import { describe, expect, it } from "vitest";
import {
  canTransition,
  describePaymentMethod,
  needsAttention,
  needsInvoice,
  type TerminalPaymentSnapshot,
} from "./terminal-payment";

describe("canTransition", () => {
  it("lets a pending charge settle either way", () => {
    expect(canTransition("pending", "approved")).toBe(true);
    expect(canTransition("pending", "failed")).toBe(true);
    expect(canTransition("pending", "action_required")).toBe(true);
  });

  it("never lets a stale poll move an approved charge back to pending", () => {
    expect(canTransition("approved", "pending")).toBe(false);
    expect(canTransition("approved", "failed")).toBe(false);
    expect(canTransition("approved", "refunded")).toBe(true);
  });

  it("keeps settled failures settled but lets action_required resolve", () => {
    expect(canTransition("failed", "approved")).toBe(false);
    expect(canTransition("expired", "pending")).toBe(false);
    expect(canTransition("action_required", "approved")).toBe(true);
    expect(canTransition("action_required", "failed")).toBe(true);
  });
});

describe("describePaymentMethod", () => {
  it("names the card type and brand", () => {
    expect(
      describePaymentMethod({
        provider: "mercadopago_point",
        orderId: "ORD1",
        methodType: "credit_card",
        methodId: "visa",
      }),
    ).toBe("Tarjeta de crédito Visa");
  });

  it("strips Mercado Pago's deb prefix from debit brands", () => {
    expect(
      describePaymentMethod({
        provider: "mercadopago_point",
        orderId: "ORD1",
        methodType: "debit_card",
        methodId: "debmaster",
      }),
    ).toBe("Tarjeta de débito Master");
  });

  it("does not repeat account money as a brand", () => {
    expect(
      describePaymentMethod({
        provider: "mercadopago_point",
        orderId: "ORD1",
        methodType: "account_money",
        methodId: "account_money",
      }),
    ).toBe("Dinero en cuenta");
  });

  it("falls back to the vendor name when nothing is known", () => {
    expect(
      describePaymentMethod({ provider: "mercadopago_point", orderId: "ORD1" }),
    ).toBe("Mercado Pago Point");
  });
});

describe("needsInvoice", () => {
  const base: TerminalPaymentSnapshot = {
    reference: "r",
    status: "approved",
    amountCents: 100,
    expiresAt: 0,
  };
  it("is true for an approved charge without an approved factura", () => {
    expect(needsInvoice(base)).toBe(true);
    expect(needsInvoice({ ...base, invoiceStatus: "rejected" })).toBe(true);
  });
  it("is false once the factura is approved or the charge did not go through", () => {
    expect(needsInvoice({ ...base, invoiceStatus: "approved" })).toBe(false);
    expect(needsInvoice({ ...base, status: "pending" })).toBe(false);
    expect(needsInvoice({ ...base, status: "failed" })).toBe(false);
  });
});

describe("needsAttention", () => {
  it("follows charges the customer can still pay or that need a check", () => {
    expect(needsAttention({ status: "pending" })).toBe(true);
    expect(needsAttention({ status: "action_required" })).toBe(true);
  });

  it("keeps a paid charge until its factura is approved", () => {
    expect(needsAttention({ status: "approved" })).toBe(true);
    expect(needsAttention({ status: "approved", invoiceStatus: "rejected" })).toBe(true);
    expect(needsAttention({ status: "approved", invoiceStatus: "approved" })).toBe(false);
  });

  it("lets settled failures go", () => {
    expect(needsAttention({ status: "failed" })).toBe(false);
    expect(needsAttention({ status: "canceled" })).toBe(false);
    expect(needsAttention({ status: "expired" })).toBe(false);
    expect(needsAttention({ status: "refunded" })).toBe(false);
  });
});
