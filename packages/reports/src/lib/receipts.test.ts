import { describe, expect, it } from "vitest";
import { isRefund, sumReceipts } from "./receipts.ts";

describe("sumReceipts", () => {
  it("nets returns out of their side and counts each kind", () => {
    expect(
      sumReceipts([
        { kind: "invoice", status: "approved", totalCents: 3000 },
        { kind: "invoice", status: "rejected", totalCents: 999 },
        { kind: "creditNote", status: "approved", totalCents: 1000 },
        { kind: "creditNote", status: "rejected", totalCents: 500 },
        { kind: "sale", status: "sale", totalCents: 2000 },
        { kind: "sale", status: "pendingInvoice", totalCents: 1500 },
        { kind: "return", status: "return", totalCents: 400 },
      ]),
    ).toEqual({
      invoicedCents: 2000,
      salesCents: 3100,
      invoices: 1,
      rejected: 2,
      creditNotes: 1,
      sales: 2,
      returns: 1,
    });
  });
});

describe("isRefund", () => {
  it("is true for the receipts that give money back", () => {
    expect(isRefund({ kind: "creditNote" })).toBe(true);
    expect(isRefund({ kind: "return" })).toBe(true);
    expect(isRefund({ kind: "invoice" })).toBe(false);
    expect(isRefund({ kind: "sale" })).toBe(false);
  });
});
