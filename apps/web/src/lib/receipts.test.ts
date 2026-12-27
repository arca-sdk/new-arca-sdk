import { describe, expect, it } from "vitest";
import { sumReceipts } from "@arca-sdk/reports/lib/receipts";
import {
  invoiceReceipt,
  mergeReceipts,
  resultPrintable,
  saleReceipt,
} from "./receipts.ts";
import type { InvoiceRow, SaleRow } from "./types.ts";

function invoice(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    _id: "inv1",
    _creationTime: 0,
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
    ...overrides,
  };
}

function creditNote(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return invoice({
    _id: "nc1",
    createdAt: 3_000,
    voucherType: 13,
    voucherNumber: 2,
    annulsId: "inv1",
    annulled: { voucherType: 11, pointOfSale: 1, voucherNumber: 7 },
    ...overrides,
  });
}

function sale(overrides: Partial<SaleRow> = {}): SaleRow {
  return {
    _id: "sale1",
    _creationTime: 0,
    createdAt: 2_000,
    totalCents: 4550,
    ...overrides,
  };
}

const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

describe("invoiceReceipt", () => {
  it("prints an approved factura and offers its nota de crédito", () => {
    const receipt = invoiceReceipt(invoice(), {});
    expect(receipt.kind).toBe("invoice");
    expect(receipt.title).toBe("Factura C");
    expect(receipt.voucher).toBe("0001-00000007");
    expect(receipt.totalCents).toBe(3000);
    expect(receipt.annullable?._id).toBe("inv1");
    expect(receipt.buildTicket).toBeDefined();
    expect(receipt.buildTicket!(80).bytes.length).toBeGreaterThan(0);
    // It is already a factura.
    expect(receipt.invoiceable).toBe(false);
  });

  it("stops offering a nota de crédito once one annulled the factura", () => {
    const receipt = invoiceReceipt(
      invoice({
        annulledBy: { voucherType: 13, pointOfSale: 1, voucherNumber: 2 },
      }),
      {},
    );
    expect(receipt.annullable).toBeUndefined();
    expect(receipt.annulledBy).toBe("Nota de Crédito C 0001-00000002");
  });

  it("has nothing to print or annul for a rejected attempt", () => {
    const receipt = invoiceReceipt(
      invoice({
        status: "rejected",
        cae: undefined,
        errors: [{ code: 10016, msg: "Fecha inválida" }],
      }),
      {},
    );
    expect(receipt.buildTicket).toBeUndefined();
    expect(receipt.annullable).toBeUndefined();
    expect(receipt.errors).toEqual([{ code: 10016, msg: "Fecha inválida" }]);
  });

  it("names and prints the factura a nota de crédito annuls", () => {
    const receipt = invoiceReceipt(creditNote(), {});
    expect(receipt.kind).toBe("creditNote");
    expect(receipt.title).toBe("Nota de Crédito C");
    expect(receipt.annuls).toBe("Factura C 0001-00000007");
    // A nota de crédito is never annulled by another one.
    expect(receipt.annullable).toBeUndefined();
    expect(decode(receipt.buildTicket!(80).bytes)).toContain(
      "Asociado: Factura C 0001-00000007",
    );
  });

  it("shows an identified receiver", () => {
    const receipt = invoiceReceipt(
      invoice({ voucherType: 1, receptorDocTipo: 80, receptorDocNro: 30711111118 }),
      {},
    );
    expect(receipt.receptor).toBe("CUIT 30-71111111-8");
  });
});

describe("saleReceipt", () => {
  it("prints a ticket without invoice", () => {
    const receipt = saleReceipt(sale(), {});
    expect(receipt.kind).toBe("sale");
    expect(receipt.title).toBe("Ticket sin factura");
    expect(receipt.status).toBe("sale");
    expect(receipt.totalCents).toBe(4550);
    expect(decode(receipt.buildTicket!(80).bytes)).toContain("$ 45.50");
    expect(receipt.invoiceable).toBe(true);
    expect(receipt.pendingInvoice).toBeUndefined();
  });

  it("shows a ticket waiting on its factura as pending, with what the retry repeats", () => {
    const receipt = saleReceipt(
      sale({
        pendingInvoice: {
          operationId: "op1",
          invoiceClass: "B",
          receptorDoc: "30111222",
        },
      }),
      {},
    );
    expect(receipt.status).toBe("pendingInvoice");
    expect(receipt.invoiceable).toBe(true);
    expect(receipt.pendingInvoice).toEqual({ invoiceClass: "B", receptor: "30111222" });
    // Its non-fiscal ticket still prints.
    expect(decode(receipt.buildTicket!(80).bytes)).toContain("$ 45.50");
  });
});

describe("resultPrintable", () => {
  const settings = {
    configured: true as const,
    cuit: 20111111112,
    environment: "homologacion" as const,
    pointOfSale: 3,
    issuerIvaCondition: "responsable_inscripto" as const,
    facturaALeyenda: false,
    hasCertificate: true,
    hasPrivateKey: true,
  };
  const approved = {
    status: "approved" as const,
    invoiceClass: "B" as const,
    voucherType: 6,
    voucherNumber: 12,
    totalCents: 1_250_000,
    docTipo: 96,
    docNro: 30111222,
    condicionIVAId: 5,
    netAmount: 10_330.58,
    ivaAmount: 2_169.42,
    cae: "70000000000001",
    caeExpiration: "20261207",
    errors: [],
    observations: [],
  };

  it("prints an approved factura with the receiver as it was sent to ARCA", () => {
    expect(resultPrintable(approved, settings)).toMatchObject({
      environment: "homologacion",
      cuit: 20111111112,
      pointOfSale: 3,
      voucherType: 6,
      voucherNumber: 12,
      amount: 12_500,
      cae: "70000000000001",
      docTipo: 96,
      docNro: 30111222,
      receptorCondicionIVAId: 5,
    });
  });

  it("has nothing to print for a rejection or without ARCA configured", () => {
    expect(
      resultPrintable({ ...approved, status: "rejected", cae: undefined }, settings),
    ).toBeUndefined();
    expect(resultPrintable(approved, { configured: false })).toBeUndefined();
  });
});

describe("sumReceipts", () => {
  it("adds facturas and tickets, takes notas de crédito out and counts rejections apart", () => {
    const receipts = [
      invoiceReceipt(invoice(), {}),
      invoiceReceipt(invoice({ _id: "inv2", amount: 12.5 }), {}),
      invoiceReceipt(creditNote(), {}),
      invoiceReceipt(invoice({ _id: "inv3", status: "rejected", cae: undefined }), {}),
      saleReceipt(sale(), {}),
      // Still a ticket without invoice until ARCA answers.
      saleReceipt(
        sale({ _id: "sale2", pendingInvoice: { operationId: "op1", invoiceClass: "C" } }),
        {},
      ),
    ];
    expect(sumReceipts(receipts)).toEqual({
      invoicedCents: 3000 + 1250 - 3000,
      salesCents: 4550 * 2,
      invoices: 2,
      rejected: 1,
      creditNotes: 1,
      sales: 2,
      returns: 0,
    });
  });
});

describe("mergeReceipts", () => {
  it("lists both tables newest first and cuts at the limit", () => {
    const merged = mergeReceipts([invoice(), creditNote()], [sale()], {});
    expect(merged.map((receipt) => receipt.key)).toEqual(["nc1", "sale1", "inv1"]);
    expect(
      mergeReceipts([invoice(), creditNote()], [sale()], {}, 2).map(
        (receipt) => receipt.key,
      ),
    ).toEqual(["nc1", "sale1"]);
  });
});
