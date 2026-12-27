import { describe, expect, it } from "vitest";
import {
  asociadoOf,
  buildArcaQrUrl,
  buildDailyCloseTicket,
  buildFacturaTicket,
  buildSaleTicket,
  invoiceQrUrl,
  isoDateInBuenosAires,
  storedInvoicePrintable,
  type BusinessInfo,
  type PrintableDailyClose,
  type PrintableInvoice,
  type PrintableItem,
  type PrintableSale,
} from "./receipt";

describe("buildArcaQrUrl", () => {
  it("reproduces the exact example from QRespecificaciones v1", () => {
    // Input and expected Base64 taken verbatim from ARCA's spec PDF.
    const url = buildArcaQrUrl({
      fecha: "2020-10-13",
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: "DOL",
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: "E",
      codAut: 70417054367476,
    });
    expect(url).toBe(
      "https://www.arca.gob.ar/fe/qr/?p=eyJ2ZXIiOjEsImZlY2hhIjoiMjAyMC0xMC0xMyIsImN1aXQiOjMwMDAwMDAwMDA3LCJwdG9WdGEiOjEwLCJ0aXBvQ21wIjoxLCJucm9DbXAiOjk0LCJpbXBvcnRlIjoxMjEwMCwibW9uZWRhIjoiRE9MIiwiY3R6Ijo2NSwidGlwb0RvY1JlYyI6ODAsIm5yb0RvY1JlYyI6MjAwMDAwMDAwMDEsInRpcG9Db2RBdXQiOiJFIiwiY29kQXV0Ijo3MDQxNzA1NDM2NzQ3Nn0=",
    );
  });

  it("decodes back to the spec's JSON", () => {
    const url = buildArcaQrUrl({
      fecha: "2020-10-13",
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: "DOL",
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: "E",
      codAut: 70417054367476,
    });
    const encoded = new URL(url).searchParams.get("p");
    expect(JSON.parse(atob(encoded ?? ""))).toEqual({
      ver: 1,
      fecha: "2020-10-13",
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: "DOL",
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: "E",
      codAut: 70417054367476,
    });
  });
});

const baseInvoice: PrintableInvoice = {
  createdAt: Date.UTC(2026, 7, 15, 13, 20, 0),
  environment: "production",
  cuit: 20123456789,
  pointOfSale: 1,
  voucherType: 11,
  voucherNumber: 42,
  amount: 1500.5,
  currency: "PES",
  cae: "70417054367476",
  caeExpiration: "20260825",
  docTipo: 99,
  docNro: 0,
};

/** The printable text of the ticket (QR bytes included, control params too). */
function ticketText(
  invoice: PrintableInvoice,
  business: BusinessInfo = { name: "Almacen" },
): string {
  return new TextDecoder("latin1").decode(
    buildFacturaTicket(invoice, business, 80).bytes,
  );
}

describe("buildFacturaTicket", () => {
  it.each([58, 80] as const)("previews the same content as the %i mm print job", (width) => {
    const invoice = { ...baseInvoice, lookupCode: "21786476800000" };
    const { lines, bytes } = buildFacturaTicket(invoice, { name: "Almacén" }, width);
    expect(lines[0]).toMatchObject({
      kind: "text",
      text: "FACTURA C",
      align: "center",
      bold: true,
      width: 2,
      height: 2,
    });
    const text = lines.filter((line) => line.kind === "text");
    expect(text.find((line) => line.text === "ALMACEN")?.align).toBe("left");
    const total = text.find((line) => line.text.startsWith("TOTAL:"));
    expect(total).toMatchObject({ bold: true, width: width === 58 ? 1 : 2, height: 2 });
    expect(total?.text).toHaveLength(width === 58 ? 32 : 24);
    expect(lines.find((line) => line.kind === "qr")?.data).toBe(invoiceQrUrl(invoice));
    expect(lines.find((line) => line.kind === "code128")?.digits).toBe(invoice.lookupCode);

    const printed = new TextDecoder("latin1").decode(bytes);
    let cursor = 0;
    for (const line of lines) {
      if (line.kind !== "text" && line.kind !== "qr") continue;
      const value = line.kind === "qr" ? line.data : line.text + "\n";
      const position = printed.indexOf(value, cursor);
      expect(position).toBeGreaterThanOrEqual(cursor);
      cursor = position + value.length;
    }
  });

  it("stays byte-identical when the optional fields are absent", () => {
    // A pre-existing caller (e.g. a Factura C without line detail) must keep
    // producing the exact same ESC/POS stream after the API grew new fields.
    const before = buildFacturaTicket(baseInvoice, { name: "Almacen" }, 80);
    const after = buildFacturaTicket(
      {
        ...baseInvoice,
        netAmount: undefined,
        ivaAmount: undefined,
        items: undefined,
        asociado: undefined,
      },
      { name: "Almacen" },
      80,
    );
    expect(after).toEqual(before);

    const text = ticketText(baseInvoice);
    expect(text).not.toContain("Neto Gravado");
    // "IVA:" alone would match "Cond. Ante IVA:", so anchor to a line start.
    expect(text).not.toContain("\nIVA:");
  });

  it("prints its lookup code under the ARCA legend", () => {
    const text = ticketText({ ...baseInvoice, lookupCode: "21786476800000" });
    expect(text).toContain("\x1dkI\x09{C");
    expect(text.indexOf("Para cambios y devoluciones")).toBeGreaterThan(
      text.indexOf("Comprobante Autorizado"),
    );
  });

  it("defaults the emitter condition to Monotributo", () => {
    expect(ticketText(baseInvoice)).toContain("Resp. Monotributo");
  });

  it("prints Resp. Inscripto for a responsable inscripto emitter", () => {
    const text = ticketText(baseInvoice, {
      name: "Comercio de Ejemplo S.R.L.",
      ivaCondition: "responsable_inscripto",
    });
    expect(text).toContain("Resp. Inscripto");
    expect(text).not.toContain("Monotributo");
  });

  it("identifies the receiver on a Factura A", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 1,
      docTipo: 80,
      docNro: 30222222229,
      receptorCondicionIVAId: 1,
    });
    expect(text).toContain("Cliente: CUIT 30-22222222-9");
    expect(text).toContain("Cond. Ante IVA: IVA Responsable Inscripto");
    expect(text).not.toContain("Consumidor Final");
  });

  it("prints the DNI when a Factura B receiver is identified", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 6,
      docTipo: 96,
      docNro: 12345678,
      receptorCondicionIVAId: 5,
    });
    expect(text).toContain("Cliente: DNI 12345678");
    expect(text).toContain("Cond. Ante IVA: Consumidor Final");
  });

  it("treats an empty items array like no items", () => {
    expect(buildFacturaTicket({ ...baseInvoice, items: [] }, {}, 58)).toEqual(
      buildFacturaTicket(baseInvoice, {}, 58),
    );
  });

  it("renders line items between the header and the totals", () => {
    const text = ticketText({
      ...baseInvoice,
      items: [
        { description: "Cafe molido 500g", quantity: 2, totalAmount: 1000.5 },
        { description: "Yerba", quantity: 1, totalAmount: 500.0 },
      ],
    });
    expect(text).toContain("2 x Cafe molido 500g");
    expect(text).toContain("$ 1000.50");
    expect(text).toContain("1 x Yerba");
    expect(text).toContain("$ 500.00");
    // The item block sits after the client header and before the TOTAL.
    expect(text.indexOf("2 x Cafe molido 500g")).toBeGreaterThan(
      text.indexOf("Cliente: Consumidor Final"),
    );
    expect(text.indexOf("2 x Cafe molido 500g")).toBeLessThan(
      text.indexOf("TOTAL:"),
    );
  });

  it("renders CbteTipo 51 as a Factura A with the RG 5477 leyenda", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 51,
      docTipo: 80,
      docNro: 30222222229,
    });
    expect(text).toContain("FACTURA A");
    expect(text).toContain("Cod.: 51");
    expect(text).toContain("OPERACION SUJETA A RETENCION");
    // Right under the header, before the emitter block.
    expect(text.indexOf("OPERACION SUJETA A RETENCION")).toBeLessThan(
      text.indexOf("ALMACEN"),
    );
  });

  it("never prints the leyenda on Factura A, B or C", () => {
    for (const voucherType of [1, 6, 11]) {
      const text = ticketText({ ...baseInvoice, voucherType });
      expect(text).not.toContain("OPERACION SUJETA A RETENCION");
    }
  });

  it("titles a nota de crédito and prints the annulled voucher reference", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 8,
      asociado: { label: "Factura B", voucher: "0001-00000042" },
    });
    expect(text).toContain("NOTA DE CREDITO B");
    expect(text).not.toContain("FACTURA B");
    expect(text).toContain("ORIGINAL   Cod.: 08");
    expect(text).toContain("Asociado: Factura B 0001-00000042");
    // The reference sits in the receiver block, before the amounts.
    expect(text.indexOf("Asociado:")).toBeGreaterThan(
      text.indexOf("Cliente: Consumidor Final"),
    );
    expect(text.indexOf("Asociado:")).toBeLessThan(text.indexOf("TOTAL:"));
  });

  it("prints the period a nota de crédito without its factura adjusts", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 13,
      periodoAsociado: { from: "2026-07-14", to: "2026-10-12" },
    });
    expect(text).toContain("NOTA DE CREDITO C");
    expect(text).toContain("Periodo asociado: 14/07/2026 al 12/10/2026");
    expect(text).not.toContain("Asociado:");
  });

  it("maps the NC letter per class (3 = A, 13 = C)", () => {
    expect(ticketText({ ...baseInvoice, voucherType: 3 })).toContain(
      "NOTA DE CREDITO A",
    );
    expect(ticketText({ ...baseInvoice, voucherType: 13 })).toContain(
      "NOTA DE CREDITO C",
    );
  });

  it("renders CbteTipo 53 as an NC A with the RG 5477 leyenda", () => {
    const text = ticketText({ ...baseInvoice, voucherType: 53 });
    expect(text).toContain("NOTA DE CREDITO A");
    expect(text).toContain("Cod.: 53");
    expect(text).toContain("OPERACION SUJETA A RETENCION");
  });

  it("puts the NC CbteTipo in the ARCA QR", () => {
    const text = ticketText({ ...baseInvoice, voucherType: 13 });
    const match = /https:\/\/www\.arca\.gob\.ar\/fe\/qr\/\?p=([A-Za-z0-9+/=]+)/.exec(
      text,
    );
    expect(match).not.toBeNull();
    expect(JSON.parse(atob(match![1]!)).tipoCmp).toBe(13);
  });

  it("prints Neto Gravado and IVA on a Factura C too (Monotributo discriminates the IVA contained)", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 11,
      netAmount: 1240.08,
      ivaAmount: 260.42,
    });
    expect(text).toContain("FACTURA C");
    expect(text).toContain("Neto Gravado:");
    expect(text).toContain("\nIVA:");
    expect(text).toContain("$ 260.42");
  });

  it("prints Neto Gravado and IVA before the TOTAL when both are present", () => {
    const text = ticketText({
      ...baseInvoice,
      voucherType: 6,
      netAmount: 1240.08,
      ivaAmount: 260.42,
    });
    expect(text).toContain("Neto Gravado:");
    expect(text).toContain("$ 1240.08");
    expect(text).toContain("\nIVA:");
    expect(text).toContain("$ 260.42");
    expect(text.indexOf("Neto Gravado:")).toBeLessThan(text.indexOf("\nIVA:"));
    expect(text.indexOf("\nIVA:")).toBeLessThan(text.indexOf("TOTAL:"));
  });
});

const baseSale: PrintableSale = {
  createdAt: Date.UTC(2026, 7, 15, 13, 20, 0),
  amount: 1500.5,
};

function saleText(
  sale: PrintableSale,
  business: BusinessInfo = { name: "Almacen", address: "Calle Falsa 123" },
): string {
  return new TextDecoder("latin1").decode(buildSaleTicket(sale, business, 80).bytes);
}

describe("buildSaleTicket", () => {
  it("prints the store header, the date and the total", () => {
    const text = saleText(baseSale);
    expect(text).toContain("TICKET");
    expect(text).toContain("ALMACEN");
    expect(text).toContain("Calle Falsa 123");
    expect(text).toContain("FECHA: 15/08/2026 10:20");
    expect(text).toContain("TOTAL:");
    expect(text).toContain("$ 1500.50");
  });

  it("carries the non-fiscal legend and nothing from ARCA", () => {
    const { lines } = buildSaleTicket(baseSale, {}, 80);
    expect(lines.some((line) => line.kind === "qr" || line.kind === "code128")).toBe(false);
    const text = saleText(baseSale);
    expect(text).toContain("NO VALIDO COMO FACTURA");
    expect(text).not.toContain("CAE");
    expect(text).not.toContain("ARCA");
    expect(text).not.toContain("Comprobante Autorizado");
    expect(text).not.toContain("CUIT");
    // No QR: the GS ( k store command never appears.
    expect(text).not.toContain("\x1d(k");
  });

  it("prints the item lines above the total", () => {
    const text = saleText({
      ...baseSale,
      items: [
        { description: "Cafe", quantity: 2, totalAmount: 1000 },
        { description: "Medialuna", quantity: 1, totalAmount: 500.5 },
      ],
    });
    expect(text).toContain("2 x Cafe");
    expect(text).toContain("$ 1000.00");
    expect(text).toContain("1 x Medialuna");
    expect(text).toContain("$ 500.50");
    expect(text.indexOf("2 x Cafe")).toBeLessThan(text.indexOf("TOTAL:"));
  });

  it("renders the narrow layout on 58 mm paper", () => {
    const narrow = new TextDecoder("latin1").decode(
      buildSaleTicket(baseSale, { name: "Almacen" }, 58).bytes,
    );
    expect(narrow).toContain("TOTAL:");
    expect(narrow.length).toBeLessThan(saleText(baseSale, { name: "Almacen" }).length);
  });

  it("prints its lookup code as a CODE128 barcode at the foot, and none without one", () => {
    const code = "11786476800000";
    const text = saleText({ ...baseSale, lookupCode: code });
    expect(text).toContain("Para cambios y devoluciones");
    // GS k 73, 7 pairs + the "{C" set selector, then the pairs as bytes.
    const pairs = code.match(/\d\d/g)!.map((pair) => String.fromCharCode(Number(pair)));
    expect(text).toContain(`\x1dkI\x09{C${pairs.join("")}`);
    expect(text.indexOf("Para cambios")).toBeGreaterThan(text.indexOf("TOTAL:"));
    expect(saleText(baseSale)).not.toContain("Para cambios");
    expect(saleText(baseSale)).not.toContain("\x1dkI");
    // A code the barcode cannot carry is left out rather than failing the ticket.
    expect(saleText({ ...baseSale, lookupCode: "123" })).not.toContain("Para cambios");
  });

  it("says a devolución without its sale has no original ticket", () => {
    const text = saleText({ ...baseSale, returnOf: {} });
    expect(text).toContain("DEVOLUCION");
    expect(text).toContain("Sin ticket original");
    expect(text).not.toContain("Ticket original:");
    expect(text).toContain("REINTEGRO:");
  });

  it("titles a devolución, names the original ticket and labels the refund", () => {
    const text = saleText({
      ...baseSale,
      amount: 500.5,
      items: [{ description: "Medialuna", quantity: 1, totalAmount: 500.5 }],
      returnOf: { createdAt: Date.UTC(2026, 7, 14, 18, 5, 0) },
    });
    expect(text).toContain("DEVOLUCION");
    expect(text).not.toContain("TICKET");
    expect(text).toContain("NO VALIDO COMO FACTURA");
    expect(text).toContain("Ticket original: 14/08/2026 15:05");
    expect(text).toContain("REINTEGRO:");
    expect(text).not.toContain("TOTAL:");
    expect(text).toContain("$ 500.50");
    // The reference sits under the date, before the lines.
    expect(text.indexOf("Ticket original:")).toBeGreaterThan(text.indexOf("FECHA:"));
    expect(text.indexOf("Ticket original:")).toBeLessThan(text.indexOf("1 x Medialuna"));
  });
});

describe("storedInvoicePrintable", () => {
  const row = {
    createdAt: Date.UTC(2026, 7, 15, 13, 20, 0),
    environment: "homologacion" as const,
    cuit: 20111111112,
    pointOfSale: 1,
    voucherType: 6,
    voucherNumber: 42,
    amount: 1210,
    currency: "PES",
    status: "approved" as const,
    cae: "76123456789012",
    caeExpiration: "20260825",
    netAmount: 1000,
    ivaAmount: 210,
  };

  it("prints an approved row as an unidentified receiver when it has none", () => {
    const printable = storedInvoicePrintable(row);
    expect(printable).toMatchObject({
      voucherType: 6,
      voucherNumber: 42,
      cae: "76123456789012",
      docTipo: 99,
      docNro: 0,
      netAmount: 1000,
    });
    expect(buildFacturaTicket(printable!, {}, 80).bytes.length).toBeGreaterThan(0);
  });

  it("keeps the identified receiver", () => {
    expect(
      storedInvoicePrintable({
        ...row,
        receptorDocTipo: 80,
        receptorDocNro: 30711111118,
        receptorCondicionIVAId: 1,
      }),
    ).toMatchObject({ docTipo: 80, docNro: 30711111118, receptorCondicionIVAId: 1 });
  });

  it("has nothing to print for a rejected attempt", () => {
    expect(
      storedInvoicePrintable({ ...row, status: "rejected", cae: undefined }),
    ).toBeUndefined();
  });
});

describe("asociadoOf", () => {
  it("names the voucher a nota de crédito annuls", () => {
    expect(asociadoOf({ voucherType: 11, pointOfSale: 2, voucherNumber: 7 })).toEqual({
      label: "Factura C",
      voucher: "0002-00000007",
    });
  });
});

describe("buildDailyCloseTicket", () => {
  const close: PrintableDailyClose = {
    day: "13/09/2026",
    tickets: 12,
    revenueCents: 1_500_050,
    invoicedCents: 1_000_000,
    salesCents: 500_050,
    discountCents: 25_000,
    units: 30,
    payments: [{ label: "Efectivo", tickets: 12, cents: 1_500_050 }],
  };
  const closeText = (printable: PrintableDailyClose) =>
    new TextDecoder("latin1").decode(
      buildDailyCloseTicket(printable, { name: "Almacen" }, 80).bytes,
    );

  it("prints the day's totals and the payment methods", () => {
    const text = closeText(close);
    expect(text).toContain("CIERRE DE CAJA");
    expect(text).toContain("DIA: 13/09/2026");
    expect(text).toContain("Unidades:");
    expect(text).toContain("Descuentos:");
    expect(text).toContain("$ 250.00");
    expect(text).toContain("MEDIOS DE PAGO");
    expect(text).toContain("Efectivo (12)");
    expect(text).toContain("$ 15000.50");
  });

  it("leaves out what the app does not record", () => {
    const { units: _units, discountCents: _discounts, ...amountsOnly } = close;
    const text = closeText({ ...amountsOnly, payments: [] });
    expect(text).toContain("Facturado:");
    expect(text).toContain("Sin factura:");
    expect(text).not.toContain("Unidades:");
    expect(text).not.toContain("Descuentos:");
    expect(text).not.toContain("MEDIOS DE PAGO");
  });
});

describe("discounts on the ticket", () => {
  const separator = "-".repeat(48);
  // 2 x $ 4800 at "2 x $ 8000", a promotion that doesn't stack with the
  // global discount.
  const silk: PrintableItem = {
    description: "SILK LECHE ALMENDRA CHOCOLATE 1 L",
    quantity: 2,
    totalAmount: 9600,
    discount: {
      rule: { kind: "pack", units: 2, packPriceCents: 800_000 },
      amount: 1600,
    },
  };
  const cookies: PrintableItem = {
    description: "GALLETITAS OREO 118 G",
    quantity: 1,
    totalAmount: 1500,
  };

  it("prints a line at list price with its promotion under it", () => {
    const text = saleText({ ...baseSale, amount: 8000, items: [silk] });
    expect(text).toContain(
      [
        "2 x SILK LECHE ALMENDRA CHOCOLATE 1 L  $ 9600.00",
        "  Promo 2 x $ 8000.00                 -$ 1600.00",
        separator,
      ].join("\n"),
    );
    // Without a global discount the TOTAL follows the lines directly.
    expect(text).not.toContain("Subtotal:");
  });

  it("names the amount a partial global discount applied to and marks what it skipped", () => {
    const text = saleText({
      ...baseSale,
      amount: 9350,
      items: [{ ...silk, withoutGlobalDiscount: true }, cookies],
      globalDiscount: { percent: 10, base: 1500, amount: 150 },
    });
    expect(text).toContain(
      [
        "2 x SILK LECHE ALMENDRA CHOCOLATE 1 L  $ 9600.00",
        "  Promo 2 x $ 8000.00 (*)             -$ 1600.00",
        "1 x GALLETITAS OREO 118 G              $ 1500.00",
        separator,
        "Subtotal:                              $ 9500.00",
        "Desc. 10% s/ $ 1500.00                 -$ 150.00",
        "(*) No acumula el desc. 10%",
        separator,
      ].join("\n"),
    );
    expect(text).toContain("$ 9350.00");
  });

  it("prints a global discount that reached every line as a plain percentage of the subtotal", () => {
    const text = saleText({
      ...baseSale,
      amount: 8550,
      items: [silk, cookies],
      globalDiscount: { percent: 10, base: 9500, amount: 950 },
    });
    expect(text).toContain(
      [
        "Subtotal:                              $ 9500.00",
        "Desc. 10%:                             -$ 950.00",
        separator,
      ].join("\n"),
    );
    expect(text).not.toContain("(*)");
  });

  it("marks the line itself when the promotion it skipped the global discount for did not discount it", () => {
    const text = saleText({
      ...baseSale,
      amount: 6150,
      items: [
        {
          description: "SILK",
          quantity: 1,
          totalAmount: 4800,
          withoutGlobalDiscount: true,
        },
        cookies,
      ],
      globalDiscount: { percent: 10, base: 1500, amount: 150 },
    });
    expect(text).toContain("1 x SILK (*)");
    expect(text).toContain("(*) No acumula el desc. 10%");
  });

  it("ignores the skipped mark without a global discount", () => {
    const text = saleText({
      ...baseSale,
      amount: 8000,
      items: [{ ...silk, withoutGlobalDiscount: true }],
    });
    expect(text).not.toContain("(*)");
  });

  it("labels every kind of promotion", () => {
    const text = saleText({
      ...baseSale,
      items: [
        {
          ...cookies,
          discount: { rule: { kind: "percent", percent: 20 }, amount: 300 },
        },
        {
          ...cookies,
          discount: { rule: { kind: "nForM", buy: 3, pay: 2 }, amount: 500 },
        },
        {
          ...cookies,
          discount: {
            rule: { kind: "price", salePriceCents: 9_900 },
            amount: 30,
          },
        },
      ],
    });
    expect(text).toContain("  Promo -20%");
    expect(text).toContain("  Promo 3x2");
    expect(text).toContain("  Oferta $ 99.00");
  });

  it("fits the rows on 58 mm paper, wrapping the amount of a long one", () => {
    const text = new TextDecoder("latin1").decode(
      buildSaleTicket(
        {
          ...baseSale,
          amount: 9350,
          items: [{ ...silk, withoutGlobalDiscount: true }, cookies],
          globalDiscount: { percent: 10, base: 1500, amount: 150 },
        },
        {},
        58,
      ).bytes,
    );
    expect(text).toContain("Desc. 10% s/ $ 1500.00 -$ 150.00\n");
    expect(text).toContain(
      "  Promo 2 x $ 8000.00 (*)\n                      -$ 1600.00\n",
    );
  });

  it("puts the discounts of a factura before Neto Gravado and IVA", () => {
    const text = ticketText({
      ...baseInvoice,
      amount: 9350,
      netAmount: 7727.27,
      ivaAmount: 1622.73,
      items: [{ ...silk, withoutGlobalDiscount: true }, cookies],
      globalDiscount: { percent: 10, base: 1500, amount: 150 },
    });
    expect(text.indexOf("  Promo 2 x $ 8000.00 (*)")).toBeGreaterThan(
      text.indexOf("Cliente:"),
    );
    expect(text.indexOf("Desc. 10% s/ $ 1500.00")).toBeLessThan(
      text.indexOf("Neto Gravado:"),
    );
    expect(text.indexOf("Neto Gravado:")).toBeLessThan(text.indexOf("TOTAL:"));
  });
});

describe("isoDateInBuenosAires", () => {
  it("uses the UTC-3 calendar date, not the local one", () => {
    // 2020-10-14 01:00 UTC is still 2020-10-13 22:00 in Buenos Aires.
    expect(isoDateInBuenosAires(Date.UTC(2020, 9, 14, 1, 0, 0))).toBe(
      "2020-10-13",
    );
  });
});
