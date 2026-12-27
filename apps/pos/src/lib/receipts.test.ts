import { describe, expect, it } from "vitest";
import {
  invoiceReceipt,
  linesWithCode,
  mergeReceipts,
  printableLines,
  receiptsWithProduct,
  saleReceipt,
  type InvoiceRow,
  type Receipt,
  type SaleRow,
} from "./receipts.ts";
import { gs1CheckDigit, type ScaleTemplate } from "./barcodes.ts";
import { sumReceipts } from "@arca-sdk/reports/lib/receipts";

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
    orgId: "o",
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
    orgId: "o",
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
    expect(receipt.buildTicket!(80).bytes.length).toBeGreaterThan(0);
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
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80).bytes);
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
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80).bytes);
    expect(text).toContain("DEVOLUCION");
    expect(text).toContain("REINTEGRO:");
  });
});

describe("returns without their sale", () => {
  it("lists a devolución without its sale as a return, with no original", () => {
    const receipt = saleReceipt(
      sale({ returnWithoutTicket: true, restocked: true, paymentMethod: "cash" }),
      {},
    );
    expect(receipt.kind).toBe("return");
    expect(receipt.status).toBe("return");
    expect(receipt.title).toBe("Devolución sin factura");
    expect(receipt.returnOf).toBe("Sin comprobante");
    expect(receipt.returnable).toBe(false);
    expect(receipt.invoiceable).toBe(false);
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80).bytes);
    expect(text).toContain("DEVOLUCION");
    expect(text).toContain("Sin ticket original");
    expect(text).not.toContain("Para cambios");
  });

  it("lists a nota de crédito without its factura with the period it adjusts", () => {
    const receipt = invoiceReceipt(
      invoice({
        voucherType: 13,
        periodoAsoc: { from: "2026-07-14", to: "2026-10-12" },
        restocked: false,
      }),
      {},
    );
    expect(receipt.kind).toBe("creditNote");
    expect(receipt.returnOf).toBe("Sin comprobante (período 14/07/2026 al 12/10/2026)");
    expect(receipt.returnable).toBe(false);
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80).bytes);
    expect(text).toContain("Periodo asociado: 14/07/2026 al 12/10/2026");
  });
});

describe("printableLines", () => {
  // 2 x $ 4.800 at "2 x $ 8.000", recorded when a promotion that doesn't
  // stack with the global discount kept it off the whole line, and a line
  // at list price that takes it.
  const silk = {
    barcode: "7791337007956",
    name: "SILK LECHE ALMENDRA CHOCOLATE 1 L",
    unitPriceCents: 480_000,
    quantity: 2,
    discount: { kind: "pack" as const, units: 2, packPriceCents: 800_000 },
    promotionId: "promo-silk",
    globalDiscountApplies: false,
    totalCents: 800_000,
  };
  const cookies = {
    barcode: "7622300",
    name: "GALLETITAS OREO 118 G",
    unitPriceCents: 150_000,
    quantity: 1,
    totalCents: 135_000,
  };

  it("prints each line at list price with its promotion, and the global discount with what it applied to", () => {
    expect(printableLines([silk, cookies], 10)).toEqual({
      items: [
        {
          description: silk.name,
          quantity: 2,
          totalAmount: 9600,
          discount: { rule: silk.discount, amount: 1600 },
          withoutGlobalDiscount: true,
        },
        {
          description: cookies.name,
          quantity: 1,
          totalAmount: 1500,
          discount: undefined,
          withoutGlobalDiscount: false,
        },
      ],
      globalDiscount: { percent: 10, base: 1500, amount: 150 },
    });
  });

  it("marks a line the global discount reached only in part", () => {
    // The pack of two skips the 10%; the third unit pays list and takes it.
    const { globalDiscountApplies: _optOut, ...pack } = silk;
    const notStacking = {
      ...pack,
      quantity: 3,
      promotionGlobalDiscountApplies: false,
      totalCents: 1_232_000,
    };
    expect(printableLines([notStacking, cookies], 10)).toEqual({
      items: [
        {
          description: silk.name,
          quantity: 3,
          totalAmount: 14_400,
          discount: { rule: silk.discount, amount: 1600 },
          withoutGlobalDiscount: true,
        },
        {
          description: cookies.name,
          quantity: 1,
          totalAmount: 1500,
          discount: undefined,
          withoutGlobalDiscount: false,
        },
      ],
      globalDiscount: { percent: 10, base: 6300, amount: 630 },
    });
    // A single unit forms no pack, so it takes the 10% like any other line.
    const single = { ...notStacking, quantity: 1, totalCents: 432_000 };
    expect(printableLines([single, cookies], 10)).toMatchObject({
      items: [
        { totalAmount: 4800, discount: undefined, withoutGlobalDiscount: false },
        { withoutGlobalDiscount: false },
      ],
      globalDiscount: { percent: 10, base: 6300, amount: 630 },
    });
  });

  it("prints what each line charged when the stored rules don't account for it", () => {
    // A returned line: a share of what was charged, without the rules.
    const returned = { ...cookies, discount: undefined, totalCents: 120_000 };
    expect(printableLines([returned], undefined)).toEqual({
      items: [{ description: cookies.name, quantity: 1, totalAmount: 1200 }],
    });
  });

  it("reaches the reprinted ticket and the detail on screen", () => {
    const receipt = saleReceipt(
      sale({
        totalCents: 935_000,
        globalDiscountPercent: 10,
        items: [silk, cookies],
      }),
      { name: "Dietetica" },
    );
    expect(receipt.discounts?.globalDiscount).toEqual({
      percent: 10,
      baseCents: 150_000,
      discountCents: 15_000,
    });
    const text = new TextDecoder("latin1").decode(receipt.buildTicket!(80).bytes);
    expect(text).toContain("  Promo 2 x $ 8000.00 (*)");
    expect(text).toContain("Desc. 10% s/ $ 1500.00");
    expect(text).toContain("$ 9350.00");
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

describe("receiptsWithProduct", () => {
  /** The store's scale layout: header 200, 3-digit PLU, whole-peso amount. */
  const weighed: ScaleTemplate = {
    template: "200PPPIIII00",
    amountDecimals: 0,
    quantityDecimals: 0,
  };
  const ean13 = (body: string) => body + gs1CheckDigit(body);
  const yerba = { ...item, barcode: "7790001", name: "Yerba Playadito 1kg" };
  const yerbaMedio = { ...item, barcode: "77900012", name: "Yerba Playadito 500g" };
  // PLU 232 at $3.450: sold through the label, counted under article 200232.
  const queso = {
    ...item,
    barcode: ean13("200232345000"),
    productBarcode: "200232",
    name: "Queso cremoso",
  };
  const almacen = { ...item, barcode: "", custom: true, name: "Almacen" };
  const receipts = mergeReceipts(
    [invoice({ createdAt: 3_000, items: [queso, yerba] })],
    [
      sale({ _id: "s1" as never, createdAt: 2_000, items: [yerbaMedio, almacen] }),
      sale({ _id: "s2" as never, createdAt: 1_000, items: [almacen] }),
    ],
    {},
  );
  const found = (
    query: string,
    on: Receipt[] = receipts,
    templates: ScaleTemplate[] = [],
  ) =>
    receiptsWithProduct(on, query, templates).map(({ receipt, lines }) => [
      receipt.createdAt,
      lines,
    ]);

  it("keeps the receipts with a line of the product, and points at the lines", () => {
    expect(found("playadito")).toEqual([
      [3_000, [1]],
      [2_000, [0]],
    ]);
    expect(found("yerva 500")).toEqual([[2_000, [0]]]);
    expect(found("almacen")).toEqual([
      [2_000, [1]],
      [1_000, [0]],
    ]);
  });

  it("means only that product when the query is a whole code", () => {
    // "7790001" also starts "77900012", which a typed prefix would match.
    expect(found("7790001")).toEqual([[3_000, [1]]]);
    // Padded to 13 digits, as an in-store code comes back from a scanner.
    expect(found("0000007790001")).toEqual([[3_000, [1]]]);
  });

  it("takes the code as stored over another spelling that is another product", () => {
    const short = { ...item, barcode: "123", name: "Pan casero" };
    const padded = { ...item, barcode: "0000000000123", name: "Pan lactal" };
    const both = mergeReceipts(
      [],
      [
        sale({ _id: "p1" as never, createdAt: 2_000, items: [short] }),
        sale({ _id: "p2" as never, createdAt: 1_000, items: [padded] }),
      ],
      {},
    );
    expect(found("123", both)).toEqual([[2_000, [0]]]);
    expect(found("0000000000123", both)).toEqual([[1_000, [0]]]);
    // With only one of them on the day, the other spelling still finds it.
    expect(found("123", both.slice(1))).toEqual([[1_000, [0]]]);
  });

  it("tries every spelling of a code before the code regardless of punctuation", () => {
    const dotted = { ...item, barcode: "1.23", name: "Pan dulce" };
    const padded = { ...item, barcode: "0000000000123", name: "Pan lactal" };
    const lettered = { ...item, barcode: "AB-123", name: "Pan de molde" };
    const day = mergeReceipts(
      [],
      [
        sale({ _id: "d1" as never, createdAt: 3_000, items: [dotted] }),
        sale({ _id: "d2" as never, createdAt: 2_000, items: [padded] }),
        sale({ _id: "d3" as never, createdAt: 1_000, items: [lettered] }),
      ],
      {},
    );
    // "1.23" folds to "123" too, but the padded spelling names a product first.
    expect(found("123", day)).toEqual([[2_000, [0]]]);
    expect(found("123", day.slice(0, 1))).toEqual([[3_000, [0]]]);
    expect(found("ab-123", day)).toEqual([[1_000, [0]]]);
  });

  it("never matches a code by its start, also on a day without the product", () => {
    expect(found("779000")).toEqual([]);
    const withoutYerba = receipts.filter((receipt) => receipt.createdAt !== 3_000);
    expect(found("7790001", withoutYerba)).toEqual([]);
  });

  it("finds a scale-sold article by its code, its label, or another of its labels", () => {
    expect(found("200232")).toEqual([[3_000, [0]]]);
    expect(found(queso.barcode)).toEqual([[3_000, [0]]]);
    // Another weight of the same cheese: only the layout knows it is PLU 232.
    const otherLabel = ean13("200232120000");
    expect(found(otherLabel)).toEqual([]);
    expect(found(otherLabel, receipts, [weighed])).toEqual([[3_000, [0]]]);
  });

  it("keeps nothing when no line matches", () => {
    expect(found("fideos")).toEqual([]);
  });
});

describe("linesWithCode", () => {
  const weighed: ScaleTemplate = {
    template: "200PPPIIII00",
    amountDecimals: 0,
    quantityDecimals: 0,
  };
  const ean13 = (body: string) => body + gs1CheckDigit(body);
  const yerba = { ...item, barcode: "7790001", name: "Yerba Playadito 1kg" };
  const yerbaMedio = { ...item, barcode: "77900012", name: "Yerba Playadito 500g" };
  const queso = {
    ...item,
    barcode: ean13("200232345000"),
    productBarcode: "200232",
    name: "Queso cremoso",
  };
  const almacen = { ...item, barcode: "", custom: true, name: "Almacen" };
  const ticket = [yerbaMedio, queso, almacen, yerba];

  it("points at the lines of the scanned product, in any spelling of its code", () => {
    expect(linesWithCode(ticket, "7790001")).toEqual([3]);
    expect(linesWithCode(ticket, "0000007790001")).toEqual([3]);
    expect(linesWithCode(ticket, "77900012")).toEqual([0]);
  });

  it("finds a weighed article by its label, or through the layout by another label", () => {
    expect(linesWithCode(ticket, queso.barcode)).toEqual([1]);
    const otherLabel = ean13("200232120000");
    expect(linesWithCode(ticket, otherLabel)).toEqual([]);
    expect(linesWithCode(ticket, otherLabel, [weighed])).toEqual([1]);
  });

  it("points at every line of the product when it was sold on several", () => {
    expect(linesWithCode([yerba, queso, yerba], "7790001")).toEqual([0, 2]);
  });

  it("points at the package whose label was scanned, not at another of the article", () => {
    const small = { ...queso, barcode: ean13("200232120000"), totalCents: 1200 };
    const packages = [queso, small];
    expect(linesWithCode(packages, small.barcode, [weighed])).toEqual([1]);
    expect(linesWithCode(packages, queso.barcode, [weighed])).toEqual([0]);
    // A label of the article that is on neither line: any of its lines.
    expect(linesWithCode(packages, ean13("200232999000"), [weighed])).toEqual([0, 1]);
  });

  it("never matches by name or by the start of a code", () => {
    expect(linesWithCode(ticket, "Almacen")).toEqual([]);
    expect(linesWithCode(ticket, "playadito")).toEqual([]);
    expect(linesWithCode(ticket, "779000")).toEqual([]);
  });
});
