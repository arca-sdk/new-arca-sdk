import { describe, expect, it } from "vitest";
import {
  invoiceReceipt,
  mergeReceipts,
  saleReceipt,
  type InvoiceRow,
  type SaleRow,
} from "./receipts.ts";

const item = {
  barcode: "7790001",
  name: "Yerba",
  unitPriceCents: 1500,
  quantity: 2,
};

function invoice(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    _id: "inv1" as InvoiceRow["_id"],
    _creationTime: 0,
    userId: "u",
    createdAt: 1_000,
    environment: "homologacion",
    cuit: 20111111112,
    pointOfSale: 1,
    voucherType: 11,
    voucherNumber: 7,
    amount: 30,
    currency: "PES",
    status: "approved",
    cae: "12345678901234",
    caeExpiration: "20261231",
    items: [item],
    ...overrides,
  };
}

function sale(overrides: Partial<SaleRow> = {}): SaleRow {
  return {
    _id: "sale1" as SaleRow["_id"],
    _creationTime: 0,
    userId: "u",
    createdAt: 2_000,
    totalCents: 3000,
    items: [item],
    ...overrides,
  };
}

describe("invoiceReceipt", () => {
  it("prints an approved factura and shows its voucher", () => {
    const receipt = invoiceReceipt(invoice(), {});
    expect(receipt.title).toBe("Factura C");
    expect(receipt.voucher).toBe("0001-00000007");
    expect(receipt.totalCents).toBe(3000);
    expect(receipt.status).toBe("approved");
    expect(receipt.buildTicket).toBeDefined();
    expect(receipt.buildTicket!(80).length).toBeGreaterThan(0);
  });

  it("has nothing to print for a rejected attempt", () => {
    const receipt = invoiceReceipt(
      invoice({
        status: "rejected",
        cae: undefined,
        errors: [{ code: 10016, msg: "Fecha inválida" }],
      }),
      {},
    );
    expect(receipt.buildTicket).toBeUndefined();
    expect(receipt.errors).toHaveLength(1);
  });

  it("charges list price for lines recorded before discounts existed", () => {
    const receipt = invoiceReceipt(invoice(), {});
    expect(receipt.items[0]!.totalCents).toBeUndefined();
    // Only the mapped ticket knows the total; the row keeps the raw line.
    expect(receipt.totalCents).toBe(3000);
  });
});

describe("saleReceipt", () => {
  it("is a non-fiscal ticket without a voucher", () => {
    const receipt = saleReceipt(sale(), {});
    expect(receipt.title).toBe("Ticket sin factura");
    expect(receipt.voucher).toBeUndefined();
    expect(receipt.status).toBe("sale");
    expect(receipt.buildTicket).toBeDefined();
  });
});

describe("mergeReceipts", () => {
  it("interleaves both tables newest first", () => {
    const merged = mergeReceipts(
      [invoice({ createdAt: 1_000 }), invoice({ _id: "inv2" as never, createdAt: 3_000 })],
      [sale({ createdAt: 2_000 })],
      {},
    );
    expect(merged.map((receipt) => receipt.createdAt)).toEqual([
      3_000, 2_000, 1_000,
    ]);
  });

  it("keeps only the latest `limit` across both tables", () => {
    const merged = mergeReceipts(
      [invoice({ createdAt: 1_000 }), invoice({ _id: "inv2" as never, createdAt: 3_000 })],
      [sale({ createdAt: 2_000 })],
      {},
      2,
    );
    expect(merged.map((receipt) => receipt.createdAt)).toEqual([3_000, 2_000]);
  });
});
