import { describe, expect, it } from "vitest";
import {
  assertInvoiceClassAllowed,
  availableInvoiceClasses,
  classAAuthorizationHint,
  computeInvoiceAmounts,
  CONSUMIDOR_FINAL,
  fecaeAmountFields,
  CREDIT_NOTE_TYPE_BY_CLASS,
  DOC_TIPO_CUIT,
  DOC_TIPO_DNI,
  DOC_TIPO_OTRO,
  receptorDocLabel,
  INVOICE_CLASS_BY_CREDIT_NOTE_TYPE,
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  invoiceClassOfVoucherType,
  isCreditNoteType,
  priceReturn,
  refundCents,
  returnedItems,
  returnedQuantities,
  isFacturaAFamily,
  isValidIvaRateId,
  netFromGrossCents,
  pricePerReferenceUnitCents,
  resolveReceptor,
  VOUCHER_TYPE_BY_CLASS,
  recordsVoucherOfAnotherOperation,
} from "../src/invoice";

describe("availableInvoiceClasses", () => {
  it("Monotributo only issues C", () => {
    expect(availableInvoiceClasses("monotributo")).toEqual(["C"]);
    // The leyenda flag is meaningless for Monotributo.
    expect(availableInvoiceClasses("monotributo", true)).toEqual(["C"]);
  });

  it("Responsable Inscripto defaults to B, with A available on request", () => {
    expect(availableInvoiceClasses("responsable_inscripto")).toEqual(["B", "A"]);
  });

  it("the RG 5477 authorization swaps A for A con leyenda", () => {
    expect(availableInvoiceClasses("responsable_inscripto", true)).toEqual([
      "B",
      "ALEY",
    ]);
  });
});

describe("assertInvoiceClassAllowed", () => {
  it("returns the CbteTipo of an allowed class", () => {
    expect(
      assertInvoiceClassAllowed({ issuerIvaCondition: "monotributo" }, "C"),
    ).toBe(11);
    expect(
      assertInvoiceClassAllowed(
        { issuerIvaCondition: "responsable_inscripto", facturaALeyenda: true },
        "ALEY",
      ),
    ).toBe(51);
  });

  it("refuses a class the issuer cannot emit", () => {
    expect(() =>
      assertInvoiceClassAllowed({ issuerIvaCondition: "monotributo" }, "B"),
    ).toThrow("Un Monotributista solo puede emitir Factura C.");
    expect(() =>
      assertInvoiceClassAllowed(
        { issuerIvaCondition: "responsable_inscripto" },
        "ALEY",
      ),
    ).toThrow("solo se puede emitir Factura B o Factura A.");
  });
});

describe("VOUCHER_TYPE_BY_CLASS", () => {
  it("maps to the WSFE CbteTipo ids", () => {
    expect(VOUCHER_TYPE_BY_CLASS).toEqual({ A: 1, ALEY: 51, B: 6, C: 11 });
  });

  it("notas de crédito map to the CbteTipo of their class", () => {
    expect(CREDIT_NOTE_TYPE_BY_CLASS).toEqual({ A: 3, ALEY: 53, B: 8, C: 13 });
  });

  it("inverts back to the invoice class", () => {
    expect(INVOICE_CLASS_BY_VOUCHER_TYPE).toEqual({
      1: "A",
      6: "B",
      11: "C",
      51: "ALEY",
    });
  });

  it("inverts the NC types back to their class too", () => {
    expect(INVOICE_CLASS_BY_CREDIT_NOTE_TYPE).toEqual({
      3: "A",
      8: "B",
      13: "C",
      53: "ALEY",
    });
    expect(isCreditNoteType(13)).toBe(true);
    expect(isCreditNoteType(11)).toBe(false);
    expect(invoiceClassOfVoucherType(11)).toBe("C");
    expect(invoiceClassOfVoucherType(53)).toBe("ALEY");
    expect(invoiceClassOfVoucherType(12)).toBeUndefined();
  });
});

describe("returnedQuantities", () => {
  it("adds up what every previous return gave back, per line", () => {
    expect(
      returnedQuantities(3, [
        { items: [{ originalLine: 0, quantity: 1 }] },
        {
          items: [
            { originalLine: 0, quantity: 1 },
            { originalLine: 2, quantity: 2 },
          ],
        },
      ]),
    ).toEqual([2, 0, 2]);
  });

  it("ignores lines without a reference or outside the ticket", () => {
    expect(
      returnedQuantities(2, [
        { items: [{ quantity: 5 }, { originalLine: 7, quantity: 1 }] },
      ]),
    ).toEqual([0, 0]);
  });
});

describe("refundCents", () => {
  // Three units charged $10.00 in total: no unit is worth exactly a third.
  const line = { quantity: 3, unitPriceCents: 400, totalCents: 1000 };

  it("shares the charged total out per unit, cumulatively", () => {
    expect(refundCents(line, 0, 1)).toBe(333);
    expect(refundCents(line, 1, 1)).toBe(334);
    expect(refundCents(line, 2, 1)).toBe(333);
    // Any way of splitting the returns adds up to what the line charged.
    expect(refundCents(line, 0, 3)).toBe(1000);
    expect(refundCents(line, 0, 2) + refundCents(line, 2, 1)).toBe(1000);
  });

  it("falls back to the list price for lines recorded without a total", () => {
    expect(refundCents({ quantity: 2, unitPriceCents: 1500 }, 0, 1)).toBe(1500);
  });
});

describe("returnedItems", () => {
  it("keeps the line's identity, drops its pricing rules and points back at it", () => {
    const items = [
      {
        barcode: "779",
        name: "Yerba",
        unitPriceCents: 1500,
        quantity: 2,
        totalCents: 2700,
        ivaRateId: 5,
        discount: { kind: "percent" as const, percent: 10 },
      },
    ];
    expect(returnedItems(items, [{ line: 0, quantity: 1, refundCents: 1350 }])).toEqual([
      {
        barcode: "779",
        custom: undefined,
        productBarcode: undefined,
        name: "Yerba",
        unitPriceCents: 1500,
        quantity: 1,
        ivaRateId: 5,
        totalCents: 1350,
        originalLine: 0,
      },
    ]);
    expect(() => returnedItems(items, [{ line: 3, quantity: 1, refundCents: 1 }])).toThrow(
      /no tiene/,
    );
  });
});

describe("priceReturn", () => {
  const lines = [
    { quantity: 2, unitPriceCents: 1500, totalCents: 3000 },
    { quantity: 3, unitPriceCents: 400, totalCents: 1000 },
  ];

  it("prices every requested line and totals the refund", () => {
    expect(priceReturn(lines, [0, 1], [{ line: 0, quantity: 2 }, { line: 1, quantity: 1 }])).toEqual({
      lines: [
        { line: 0, quantity: 2, refundCents: 3000 },
        { line: 1, quantity: 1, refundCents: 334 },
      ],
      totalCents: 3334,
    });
  });

  it("refuses more units than the line still has to give back", () => {
    expect(() => priceReturn(lines, [1, 0], [{ line: 0, quantity: 2 }])).toThrow(
      /Solo quedan 1 unidad/,
    );
    expect(() => priceReturn(lines, [2, 0], [{ line: 0, quantity: 1 }])).toThrow(
      /ya se devolvió por completo/,
    );
  });

  it("refuses an empty request, an unknown line, a repeated line and a bad count", () => {
    expect(() => priceReturn(lines, [0, 0], [])).toThrow(/al menos un producto/);
    expect(() => priceReturn(lines, [0, 0], [{ line: 2, quantity: 1 }])).toThrow(
      /no tiene/,
    );
    expect(() =>
      priceReturn(lines, [0, 0], [
        { line: 0, quantity: 1 },
        { line: 0, quantity: 1 },
      ]),
    ).toThrow(/repite/);
    expect(() => priceReturn(lines, [0, 0], [{ line: 0, quantity: 0 }])).toThrow(
      /entero positivo/,
    );
    expect(() => priceReturn(lines, [0, 0], [{ line: 0, quantity: 1.5 }])).toThrow(
      /entero positivo/,
    );
  });
});

describe("isFacturaAFamily", () => {
  it("covers A and ALEY only", () => {
    expect(isFacturaAFamily("A")).toBe(true);
    expect(isFacturaAFamily("ALEY")).toBe(true);
    expect(isFacturaAFamily("B")).toBe(false);
    expect(isFacturaAFamily("C")).toBe(false);
  });
});

describe("invoiceClassLabel", () => {
  it("names CbteTipo 51 as the leyenda variant", () => {
    expect(invoiceClassLabel(51)).toBe(
      "Factura A (Operación sujeta a retención)",
    );
    expect(invoiceClassLabel(1)).toBe("Factura A");
  });

  it("labels facturas, notas de débito and notas de crédito per class", () => {
    expect(invoiceClassLabel(2)).toBe("Nota de Débito A");
    expect(invoiceClassLabel(3)).toBe("Nota de Crédito A");
    expect(invoiceClassLabel(6)).toBe("Factura B");
    expect(invoiceClassLabel(7)).toBe("Nota de Débito B");
    expect(invoiceClassLabel(8)).toBe("Nota de Crédito B");
    expect(invoiceClassLabel(11)).toBe("Factura C");
    expect(invoiceClassLabel(12)).toBe("Nota de Débito C");
    expect(invoiceClassLabel(13)).toBe("Nota de Crédito C");
    expect(invoiceClassLabel(52)).toBe(
      "Nota de Débito A (Operación sujeta a retención)",
    );
    expect(invoiceClassLabel(53)).toBe(
      "Nota de Crédito A (Operación sujeta a retención)",
    );
  });

  it("falls back to the raw CbteTipo for unknown types", () => {
    expect(invoiceClassLabel(49)).toBe("Comprobante 49");
  });
});

describe("computeInvoiceAmounts", () => {
  it("discriminates the IVA regardless of class: 2 × 1210.00 splits into net 2000.00 + IVA 420.00", () => {
    // The class is not an input: a Factura C (Monotributo) prints the same
    // breakdown a Factura B does; only fecaeAmountFields tells them apart.
    const amounts = computeInvoiceAmounts([
      { unitPriceCents: 121_000, quantity: 2, ivaRateId: 5 },
    ]);
    expect(amounts).toEqual({
      totalCents: 242_000,
      netCents: 200_000,
      ivaCents: 42_000,
      buckets: [{ id: 5, baseCents: 200_000, importeCents: 42_000 }],
    });
  });

  it("Factura B at 21%: gross 1210.00 splits into net 1000.00 + IVA 210.00", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 121_000, quantity: 1, ivaRateId: 5 }],
    );
    expect(amounts).toEqual({
      totalCents: 121_000,
      netCents: 100_000,
      ivaCents: 21_000,
      buckets: [{ id: 5, baseCents: 100_000, importeCents: 21_000 }],
    });
  });

  it("groups by rate: same rate accumulates into one bucket (ids must not repeat)", () => {
    const amounts = computeInvoiceAmounts(
      [
        { unitPriceCents: 60_500, quantity: 1, ivaRateId: 5 },
        { unitPriceCents: 60_500, quantity: 1, ivaRateId: 5 },
        { unitPriceCents: 110_500, quantity: 1, ivaRateId: 4 },
      ],
    );
    expect(amounts.buckets).toHaveLength(2);
    const at21 = amounts.buckets.find((b) => b.id === 5)!;
    const at105 = amounts.buckets.find((b) => b.id === 4)!;
    expect(at21).toEqual({ id: 5, baseCents: 100_000, importeCents: 21_000 });
    expect(at105).toEqual({ id: 4, baseCents: 100_000, importeCents: 10_500 });
    expect(amounts.totalCents).toBe(231_500);
    expect(amounts.netCents).toBe(200_000);
    expect(amounts.ivaCents).toBe(31_500);
  });

  it("ImpTotal always equals ImpNeto + ImpIVA, even with awkward amounts", () => {
    for (const cents of [1, 99, 12_345, 100_001, 33_333_333]) {
      for (const rate of [3, 4, 5, 6, 8, 9]) {
        const amounts = computeInvoiceAmounts(
          [{ unitPriceCents: cents, quantity: 3, ivaRateId: rate }],
        );
        expect(amounts.netCents + amounts.ivaCents).toBe(amounts.totalCents);
      }
    }
  });

  it("each bucket's Importe stays within ARCA's 0.01 tolerance of BaseImp × rate (obs 1006, §6)", () => {
    // base is within half a cent of gross/(1+rate), so the deviation of
    // importe (= gross − base) from base × rate is at most (1+rate)/2 cents
    // — 0.605 cents at 21%, always under the service's 1-cent tolerance.
    for (const cents of [7, 101, 9_999, 1_234_567]) {
      const amounts = computeInvoiceAmounts(
        [{ unitPriceCents: cents, quantity: 1, ivaRateId: 5 }],
      );
      const bucket = amounts.buckets[0]!;
      expect(
        Math.abs(bucket.importeCents - bucket.baseCents * 0.21),
      ).toBeLessThan(1);
    }
  });

  it("a 0% product yields an Id 3 bucket with zero IVA (allowed when ImpIVA is 0)", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 50_000, quantity: 1, ivaRateId: 3 }],
    );
    expect(amounts.buckets).toEqual([
      { id: 3, baseCents: 50_000, importeCents: 0 },
    ]);
    expect(amounts.ivaCents).toBe(0);
  });

  it("defaults a line without a rate to 21%", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 121_000, quantity: 1 }],
    );
    expect(amounts.buckets[0]?.id).toBe(5);
  });

  it("discounts reduce the gross before the net is derived", () => {
    // 2x1 on 1210.00 → 1210.00 charged → net 1000.00 + IVA 210.00.
    const amounts = computeInvoiceAmounts(
      [
        {
          unitPriceCents: 121_000,
          quantity: 2,
          ivaRateId: 5,
          discount: { kind: "nForM", buy: 2, pay: 1 },
        },
      ],
    );
    expect(amounts).toEqual({
      totalCents: 121_000,
      netCents: 100_000,
      ivaCents: 21_000,
      buckets: [{ id: 5, baseCents: 100_000, importeCents: 21_000 }],
    });
  });

  it("the global discount skips lines that opted out", () => {
    const amounts = computeInvoiceAmounts(
      [
        // Opted out: still pays the full 1000.
        {
          unitPriceCents: 100_000,
          quantity: 1,
          ivaRateId: 5,
          globalDiscountApplies: false,
        },
        // 10% global: pays 900.
        { unitPriceCents: 100_000, quantity: 1, ivaRateId: 4 },
      ],
      10,
    );
    expect(amounts.totalCents).toBe(190_000);
    const at21 = amounts.buckets.find((b) => b.id === 5)!;
    const at105 = amounts.buckets.find((b) => b.id === 4)!;
    expect(at21.baseCents + at21.importeCents).toBe(100_000);
    expect(at105.baseCents + at105.importeCents).toBe(90_000);
  });

  it("ImpTotal = ImpNeto + ImpIVA still holds with stacked discounts", () => {
    for (const percent of [1, 7, 15, 50, 99]) {
      const amounts = computeInvoiceAmounts(
        [
          {
            unitPriceCents: 33_337,
            quantity: 3,
            ivaRateId: 5,
            discount: { kind: "percent", percent: 20 },
          },
          {
            unitPriceCents: 12_901,
            quantity: 2,
            ivaRateId: 4,
            discount: { kind: "price", salePriceCents: 9_901 },
          },
          {
            unitPriceCents: 777,
            quantity: 5,
            ivaRateId: 3,
            discount: { kind: "nForM", buy: 2, pay: 1 },
            globalDiscountApplies: false,
          },
        ],
        percent,
      );
      expect(amounts.netCents + amounts.ivaCents).toBe(amounts.totalCents);
    }
  });

  it("drops a rate whose lines were discounted to zero (BaseImp must be > 0)", () => {
    // 100 cents − 99% → 1 cent; a 99% global on 1 cent rounds to 1 → 0 left.
    const amounts = computeInvoiceAmounts(
      [
        {
          unitPriceCents: 100,
          quantity: 1,
          ivaRateId: 5,
          discount: { kind: "percent", percent: 99 },
        },
        { unitPriceCents: 100_000, quantity: 1, ivaRateId: 4 },
      ],
      99,
    );
    expect(amounts.buckets.map((b) => b.id)).toEqual([4]);
    expect(amounts.netCents + amounts.ivaCents).toBe(amounts.totalCents);
  });
});

describe("fecaeAmountFields", () => {
  const amounts = computeInvoiceAmounts([
    { unitPriceCents: 121_000, quantity: 1, ivaRateId: 5 },
    { unitPriceCents: 22_100, quantity: 1, ivaRateId: 4 },
  ]);

  it("A/B send ImpNeto/ImpIVA and one AlicIva per rate", () => {
    for (const invoiceClass of ["A", "ALEY", "B"] as const) {
      expect(fecaeAmountFields(amounts, invoiceClass)).toEqual({
        ImpTotal: 1431,
        ImpTotConc: 0,
        ImpNeto: 1200,
        ImpOpEx: 0,
        ImpTrib: 0,
        ImpIVA: 231,
        Iva: {
          AlicIva: [
            { Id: 5, BaseImp: 1000, Importe: 210 },
            { Id: 4, BaseImp: 200, Importe: 21 },
          ],
        },
      });
    }
  });

  it("C sends the total as ImpNeto, ImpIVA 0 and no Iva array (§4.4, 1438/1443)", () => {
    const fields = fecaeAmountFields(amounts, "C");
    expect(fields).toEqual({
      ImpTotal: 1431,
      ImpTotConc: 0,
      ImpNeto: 1431,
      ImpOpEx: 0,
      ImpTrib: 0,
      ImpIVA: 0,
    });
    expect("Iva" in fields).toBe(false);
    // The breakdown itself is untouched: it still prints on the C ticket.
    expect(amounts.ivaCents).toBe(23_100);
  });

  it("sends no Iva array when nothing is left to tax", () => {
    const fields = fecaeAmountFields(computeInvoiceAmounts([]), "B");
    expect(fields.ImpIVA).toBe(0);
    expect("Iva" in fields).toBe(false);
  });
});

describe("resolveReceptor", () => {
  const issuerCuit = 30_500_000_003;

  it("A: resolves a valid CUIT with the default condition (Responsable Inscripto)", () => {
    expect(
      resolveReceptor(
        { invoiceClass: "A", receptorCuit: "30-71234567-1" },
        issuerCuit,
      ),
    ).toEqual({ docTipo: DOC_TIPO_CUIT, docNro: 30_712_345_671, condicionIVAId: 1 });
  });

  it("A: requires the receptor CUIT", () => {
    expect(() => resolveReceptor({ invoiceClass: "A" }, issuerCuit)).toThrow(
      "La Factura A requiere el CUIT del receptor.",
    );
  });

  it("ALEY: shares the class-A receiver rules", () => {
    expect(
      resolveReceptor(
        { invoiceClass: "ALEY", receptorCuit: "30-71234567-1" },
        issuerCuit,
      ),
    ).toEqual({ docTipo: DOC_TIPO_CUIT, docNro: 30_712_345_671, condicionIVAId: 1 });
    expect(() => resolveReceptor({ invoiceClass: "ALEY" }, issuerCuit)).toThrow(
      "La Factura A requiere el CUIT del receptor.",
    );
  });

  it("A: rejects a CUIT outside the 20e9–60e9 range", () => {
    // Valid check digit, but the number sits below the 20e9 floor.
    expect(() =>
      resolveReceptor(
        { invoiceClass: "A", receptorCuit: "10123456780" },
        issuerCuit,
      ),
    ).toThrow("El CUIT del receptor está fuera del rango válido.");
  });

  it("A: rejects the issuer as its own receptor", () => {
    expect(() =>
      resolveReceptor(
        { invoiceClass: "A", receptorCuit: "30500000003" },
        issuerCuit,
      ),
    ).toThrow("El receptor no puede ser el mismo emisor.");
  });

  it("A: rejects conditions that are not valid for Factura A", () => {
    expect(() =>
      resolveReceptor(
        {
          invoiceClass: "A",
          receptorCuit: "30712345671",
          receptorCondicionIVAId: 5,
        },
        issuerCuit,
      ),
    ).toThrow("Condición de IVA del receptor inválida para Factura A.");
  });

  it("B: an 11-digit document travels as a CUIT", () => {
    expect(
      resolveReceptor(
        { invoiceClass: "B", receptorDoc: "20-12345678-6" },
        issuerCuit,
      ),
    ).toEqual({
      docTipo: DOC_TIPO_CUIT,
      docNro: 20_123_456_786,
      condicionIVAId: CONSUMIDOR_FINAL,
    });
  });

  it("B: a 6–9 digit document travels as a DNI", () => {
    expect(
      resolveReceptor(
        { invoiceClass: "B", receptorDoc: "12.345.678" },
        issuerCuit,
      ),
    ).toEqual({
      docTipo: DOC_TIPO_DNI,
      docNro: 12_345_678,
      condicionIVAId: CONSUMIDOR_FINAL,
    });
  });

  it("B: rejects a document that is neither a DNI nor a CUIT", () => {
    expect(() =>
      resolveReceptor({ invoiceClass: "B", receptorDoc: "12345" }, issuerCuit),
    ).toThrow(
      "Documento del receptor inválido: se espera un DNI (6 a 9 dígitos) o un CUIT (11 dígitos).",
    );
  });

  it("B without a document and C always resolve to consumidor final sin identificar", () => {
    const expected = {
      docTipo: DOC_TIPO_OTRO,
      docNro: 0,
      condicionIVAId: CONSUMIDOR_FINAL,
    };
    expect(resolveReceptor({ invoiceClass: "B" }, issuerCuit)).toEqual(expected);
    expect(
      resolveReceptor(
        { invoiceClass: "C", receptorCuit: "30712345671", receptorDoc: "123456" },
        issuerCuit,
      ),
    ).toEqual(expected);
  });
});

describe("netFromGrossCents", () => {
  it("removes 21% with half-even rounding: 210.00 → 173.55", () => {
    expect(netFromGrossCents(21_000, 5)).toBe(17_355);
  });

  it("defaults a missing rate id to 21%", () => {
    expect(netFromGrossCents(21_000, undefined)).toBe(17_355);
  });

  it("handles 10,5% and 0%", () => {
    expect(netFromGrossCents(22_100, 4)).toBe(20_000);
    expect(netFromGrossCents(22_100, 3)).toBe(22_100);
  });

  it("matches the BaseImp computeInvoiceAmounts sends for the same gross", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 99_999, quantity: 1, ivaRateId: 6 }],
    );
    expect(netFromGrossCents(99_999, 6)).toBe(amounts.buckets[0]?.baseCents);
  });

  it("rejects an unknown rate id", () => {
    expect(() => netFromGrossCents(1_000, 7)).toThrow(/desconocida/);
  });
});

describe("pricePerReferenceUnitCents", () => {
  it("scales the unit price to a kilo: $50 for 500 g is $100/kg", () => {
    expect(pricePerReferenceUnitCents(5_000, { quantity: 500, unit: "g" })).toBe(10_000);
    expect(pricePerReferenceUnitCents(84_500, { quantity: 1000, unit: "g" })).toBe(84_500);
  });

  it("scales to a litre for a volume and to one unit for a count", () => {
    expect(pricePerReferenceUnitCents(45_000, { quantity: 2250, unit: "ml" })).toBe(20_000);
    expect(pricePerReferenceUnitCents(37_800, { quantity: 900, unit: "ml" })).toBe(42_000);
    expect(pricePerReferenceUnitCents(120_000, { quantity: 12, unit: "u" })).toBe(10_000);
  });

  it("rounds half-even to the cent", () => {
    // 299.00 / 460 g → 650.000 → exact; 1.00 / 3 g → 333.333… → 333.33
    expect(pricePerReferenceUnitCents(29_900, { quantity: 460, unit: "g" })).toBe(65_000);
    expect(pricePerReferenceUnitCents(100, { quantity: 3, unit: "g" })).toBe(33_333);
    // Exact .5 ties go to the even cent: 62.5 → 62, 187.5 → 188.
    expect(pricePerReferenceUnitCents(1, { quantity: 16, unit: "g" })).toBe(62);
    expect(pricePerReferenceUnitCents(3, { quantity: 16, unit: "g" })).toBe(188);
    expect(pricePerReferenceUnitCents(1, { quantity: 2, unit: "u" })).toBe(0);
    expect(pricePerReferenceUnitCents(3, { quantity: 2, unit: "u" })).toBe(2);
  });

  it("rejects a content that isn't a whole positive quantity", () => {
    expect(() => pricePerReferenceUnitCents(5_000, { quantity: 0, unit: "g" })).toThrow(/contenido/);
    expect(() => pricePerReferenceUnitCents(5_000, { quantity: 12.5, unit: "g" })).toThrow(/contenido/);
  });
});

describe("isValidIvaRateId", () => {
  it("knows the §3.4 ids and nothing else", () => {
    for (const id of [3, 4, 5, 6, 8, 9]) expect(isValidIvaRateId(id)).toBe(true);
    expect(isValidIvaRateId(7)).toBe(false);
    expect(isValidIvaRateId(0)).toBe(false);
  });
});

describe("classAAuthorizationHint", () => {
  const notAuthorized = [
    {
      code: 10000,
      msg: "El emisor no se encuentra autorizado a emitir comprobantes clase A.",
    },
  ];

  it("explains the class-A authorization 10000 for the class-A family only", () => {
    expect(classAAuthorizationHint("A", notAuthorized)).toMatch(/clase A/);
    expect(classAAuthorizationHint("ALEY", notAuthorized)).toMatch(/clase A/);
    expect(classAAuthorizationHint("B", notAuthorized)).toBeUndefined();
    expect(classAAuthorizationHint(null, notAuthorized)).toBeUndefined();
  });

  it("stays quiet for the other issuer validations that share code 10000", () => {
    const otherIssuerFailures = [
      { code: 10000, msg: "El CUIT informado debe estar registrado y activo." },
      { code: 10000, msg: "El domicilio fiscal del emisor es inválido." },
      { code: 10000, msg: "" },
      { code: 10000 },
    ];
    for (const error of otherIssuerFailures) {
      expect(classAAuthorizationHint("A", [error])).toBeUndefined();
    }
  });

  it("stays quiet for other errors", () => {
    expect(classAAuthorizationHint("A", [{ code: 10016, msg: "x" }])).toBeUndefined();
    expect(classAAuthorizationHint("A", [])).toBeUndefined();
  });
});

describe("receptorDocLabel", () => {
  it("formats a CUIT with its dashes and a DNI as is", () => {
    expect(receptorDocLabel(DOC_TIPO_CUIT, 30719339448)).toBe(
      "CUIT 30-71933944-8",
    );
    expect(receptorDocLabel(DOC_TIPO_DNI, 12345678)).toBe("DNI 12345678");
    expect(receptorDocLabel(1, 555)).toBe("Doc. 555");
  });

  it("is undefined for an unidentified consumidor final", () => {
    expect(receptorDocLabel(DOC_TIPO_OTRO, 0)).toBeUndefined();
    expect(receptorDocLabel(undefined, undefined)).toBeUndefined();
  });
});

describe("recordsVoucherOfAnotherOperation", () => {
  const voucher = {
    environment: "production",
    cuit: 20123456786,
    pointOfSale: 3,
    voucherType: 11,
    voucherNumber: 43,
  };
  const row = { ...voucher, status: "approved", operationId: "other" };

  it("recognizes the approved record of the same voucher under another operation", () => {
    expect(recordsVoucherOfAnotherOperation(row, voucher, "mine")).toBe(true);
    expect(recordsVoucherOfAnotherOperation({ ...row, operationId: undefined }, voucher, "mine")).toBe(true);
  });

  it("does not count the operation's own record, a rejection, or another series", () => {
    expect(recordsVoucherOfAnotherOperation(row, voucher, "other")).toBe(false);
    expect(recordsVoucherOfAnotherOperation({ ...row, status: "rejected" }, voucher, "mine")).toBe(false);
    expect(recordsVoucherOfAnotherOperation({ ...row, environment: "homologacion" }, voucher, "mine")).toBe(false);
    expect(recordsVoucherOfAnotherOperation({ ...row, pointOfSale: 4 }, voucher, "mine")).toBe(false);
  });
});
