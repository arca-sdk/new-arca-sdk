import { describe, expect, it } from "vitest";
import {
  invoiceReceipt,
  mergeReceipts,
  saleReceipt,
  sumReceipts,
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

  it("can be given back while it has line detail", () => {
    expect(invoiceReceipt(invoice(), {}).returnable).toBe(true);
    expect(invoiceReceipt(invoice({ items: undefined }), {}).returnable).toBe(false);
    expect(
      invoiceReceipt(invoice({ status: "rejected", cae: undefined }), {})
        .returnable,
    ).toBe(false);
  });

  it("lists a nota de crédito with the factura it credits and prints the reference", () => {
    const receipt = invoiceReceipt(
      invoice({
        _id: "nc1" as never,
        voucherType: 13,
        voucherNumber: 2,
        amount: 15,
        items: [{ ...item, quantity: 1, totalCents: 1500, originalLine: 0 }],
        annulsId: "inv1" as never,
        restocked: true,
        annulled: { voucherType: 11, pointOfSale: 1, voucherNumber: 7 },
      }),
      {},
    );
    expect(receipt.kind).toBe("creditNote");
    expect(receipt.title).toBe("Nota de Crédito C");
    expect(receipt.returnOf).toBe("Factura C 0001-00000007");
    expect(receipt.restocked).toBe(true);
    expect(receipt.returnable).toBe(false);
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80));
    expect(text).toContain("NOTA DE CREDITO C");
    expect(text).toContain("Asociado: Factura C 0001-00000007");
  });
});

describe("saleReceipt", () => {
  it("is a non-fiscal ticket without a voucher", () => {
    const receipt = saleReceipt(sale(), {});
    expect(receipt.title).toBe("Ticket sin factura");
    expect(receipt.voucher).toBeUndefined();
    expect(receipt.status).toBe("sale");
    expect(receipt.kind).toBe("sale");
    expect(receipt.returnable).toBe(true);
    expect(receipt.invoiceable).toBe(true);
    expect(receipt.pendingInvoice).toBeUndefined();
    expect(receipt.buildTicket).toBeDefined();
  });

  it("flags a ticket waiting on a factura whose outcome was never learned", () => {
    const receipt = saleReceipt(
      sale({
        pendingInvoice: {
          operationId: "op1",
          invoiceClass: "A",
          receptorCuit: "30-71234567-8",
          receptorCondicionIVAId: 1,
        },
      }),
      {},
    );
    expect(receipt.kind).toBe("sale");
    expect(receipt.status).toBe("pendingInvoice");
    expect(receipt.invoiceable).toBe(true);
    // The factura is settled before anything is given back.
    expect(receipt.returnable).toBe(false);
    expect(receipt.pendingInvoice).toEqual({
      invoiceClass: "A",
      receptor: "30-71234567-8",
    });
  });

  it("lists a devolución with the ticket it gives back and prints it as one", () => {
    const receipt = saleReceipt(
      sale({
        _id: "ret1" as never,
        createdAt: 5_000,
        totalCents: 1500,
        items: [{ ...item, quantity: 1, totalCents: 1500, originalLine: 0 }],
        returnedSaleId: "sale1" as never,
        restocked: false,
        returned: { createdAt: 2_000 },
      }),
      {},
    );
    expect(receipt.kind).toBe("return");
    expect(receipt.status).toBe("return");
    expect(receipt.title).toBe("Devolución sin factura");
    expect(receipt.returnOf).toMatch(/^Ticket del /);
    expect(receipt.restocked).toBe(false);
    expect(receipt.returnable).toBe(false);
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80));
    expect(text).toContain("DEVOLUCION");
    expect(text).toContain("REINTEGRO:");
  });
});

describe("sumReceipts", () => {
  it("nets returns out of their side and counts each kind", () => {
    const receipts = mergeReceipts(
      [
        invoice(),
        invoice({ _id: "inv2" as never, status: "rejected", cae: undefined }),
        invoice({
          _id: "nc1" as never,
          voucherType: 13,
          amount: 10,
          annulsId: "inv1" as never,
        }),
      ],
      [
        sale(),
        sale({ _id: "ret1" as never, totalCents: 500, returnedSaleId: "sale1" as never }),
      ],
      {},
    );
    expect(sumReceipts(receipts)).toEqual({
      invoicedCents: 2000,
      salesCents: 2500,
      invoices: 1,
      rejected: 1,
      creditNotes: 1,
      sales: 1,
      returns: 1,
    });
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
