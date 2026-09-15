import { describe, expect, it } from "vitest";
import {
  centsToPriceInput,
  formatArs,
  formatCents,
  detectNetContent,
  formatCuit,
  formatNetContent,
  formatVoucher,
  formatYyyymmdd,
  isoDateInBuenosAires,
  MAX_AMOUNT_CENTS,
  parseNetContent,
  parsePriceToCents,
  referenceUnitLabel,
  yyyymmddInBuenosAires,
} from "../src/format";

describe("formatArs / formatCents", () => {
  // Intl separates the symbol with a no-break space; compare on plain spaces.
  const plain = (s: string) => s.replaceAll(/\s/g, " ");

  it("uses es-AR currency conventions", () => {
    expect(plain(formatArs(1234.5))).toBe("$ 1.234,50");
    expect(plain(formatCents(123_450))).toBe("$ 1.234,50");
    expect(plain(formatCents(0))).toBe("$ 0,00");
  });
});

describe("formatNetContent", () => {
  it("shows base units below a thousand and kilos or litres from there on", () => {
    expect(formatNetContent({ quantity: 500, unit: "g" })).toBe("500 g");
    expect(formatNetContent({ quantity: 999, unit: "g" })).toBe("999 g");
    expect(formatNetContent({ quantity: 1000, unit: "g" })).toBe("1 kg");
    expect(formatNetContent({ quantity: 1250, unit: "g" })).toBe("1,25 kg");
    expect(formatNetContent({ quantity: 2_275, unit: "g" })).toBe("2,275 kg");
    expect(formatNetContent({ quantity: 900, unit: "ml" })).toBe("900 ml");
    expect(formatNetContent({ quantity: 2_250, unit: "ml" })).toBe("2,25 L");
    expect(formatNetContent({ quantity: 12, unit: "u" })).toBe("12 u");
  });

  it("names the unit a label compares prices by", () => {
    expect(referenceUnitLabel("g")).toBe("kg");
    expect(referenceUnitLabel("ml")).toBe("L");
    expect(referenceUnitLabel("u")).toBe("u");
  });
});

describe("parseNetContent", () => {
  it("reads weights, volumes and counts with or without a space", () => {
    expect(parseNetContent("500g")).toEqual({ quantity: 500, unit: "g" });
    expect(parseNetContent("500 g")).toEqual({ quantity: 500, unit: "g" });
    expect(parseNetContent(" 500 gr ")).toEqual({ quantity: 500, unit: "g" });
    expect(parseNetContent("1kg")).toEqual({ quantity: 1000, unit: "g" });
    expect(parseNetContent("1,5 kg")).toEqual({ quantity: 1500, unit: "g" });
    expect(parseNetContent("2.275 Kg")).toEqual({ quantity: 2275, unit: "g" });
    expect(parseNetContent("900ml")).toEqual({ quantity: 900, unit: "ml" });
    expect(parseNetContent("900 mL")).toEqual({ quantity: 900, unit: "ml" });
    expect(parseNetContent("473 cc")).toEqual({ quantity: 473, unit: "ml" });
    expect(parseNetContent("473cm3")).toEqual({ quantity: 473, unit: "ml" });
    expect(parseNetContent("1L")).toEqual({ quantity: 1000, unit: "ml" });
    expect(parseNetContent("2,25 l")).toEqual({ quantity: 2250, unit: "ml" });
    expect(parseNetContent("1 lt")).toEqual({ quantity: 1000, unit: "ml" });
    expect(parseNetContent("12u")).toEqual({ quantity: 12, unit: "u" });
    expect(parseNetContent("12 unidades")).toEqual({ quantity: 12, unit: "u" });
  });

  it("reads back everything formatNetContent writes", () => {
    for (const content of [
      { quantity: 500, unit: "g" as const },
      { quantity: 1250, unit: "g" as const },
      { quantity: 2275, unit: "g" as const },
      { quantity: 900, unit: "ml" as const },
      { quantity: 2250, unit: "ml" as const },
      { quantity: 12, unit: "u" as const },
    ]) {
      expect(parseNetContent(formatNetContent(content))).toEqual(content);
    }
  });

  it("rejects an empty field, a missing or unknown unit and a fraction of a base unit", () => {
    expect(parseNetContent("")).toBeUndefined();
    expect(parseNetContent("500")).toBeUndefined();
    expect(parseNetContent("g")).toBeUndefined();
    expect(parseNetContent("500 oz")).toBeUndefined();
    expect(parseNetContent("0 g")).toBeUndefined();
    expect(parseNetContent("0,5 g")).toBeUndefined();
    expect(parseNetContent("0,0005 kg")).toBeUndefined();
    expect(parseNetContent("1,5 u")).toBeUndefined();
    expect(parseNetContent("500 g extra")).toBeUndefined();
  });
});

describe("detectNetContent", () => {
  it("finds the pack size in a product name, spaced or not", () => {
    expect(detectNetContent("Yerba mate 1kg")).toEqual({ quantity: 1000, unit: "g" });
    expect(detectNetContent("Pan lactal 460g")).toEqual({ quantity: 460, unit: "g" });
    expect(detectNetContent("Azúcar 1 Kg.")).toEqual({ quantity: 1000, unit: "g" });
    expect(detectNetContent("Harina 000 x 1 kilo")).toEqual({ quantity: 1000, unit: "g" });
    expect(detectNetContent("Café 250 grs")).toEqual({ quantity: 250, unit: "g" });
    expect(detectNetContent("Aceite de girasol 900ml")).toEqual({ quantity: 900, unit: "ml" });
    expect(detectNetContent("Gaseosa cola 2.25L")).toEqual({ quantity: 2250, unit: "ml" });
    expect(detectNetContent("Vino tinto 750 cc")).toEqual({ quantity: 750, unit: "ml" });
    expect(detectNetContent("Leche entera 1 lt")).toEqual({ quantity: 1000, unit: "ml" });
    expect(detectNetContent("Agua 1,5 Litros")).toEqual({ quantity: 1500, unit: "ml" });
    expect(detectNetContent("Servilletas 100 u")).toEqual({ quantity: 100, unit: "u" });
    expect(detectNetContent("Pañales M 36 unidades")).toEqual({ quantity: 36, unit: "u" });
  });

  it("adds up a multipack written with an x", () => {
    expect(detectNetContent("Cerveza 6x473ml")).toEqual({ quantity: 2838, unit: "ml" });
    expect(detectNetContent("Agua 6 x 1,5 L")).toEqual({ quantity: 9000, unit: "ml" });
    expect(detectNetContent("Yogur 125g x 4")).toEqual({ quantity: 500, unit: "g" });
  });

  it("reads a product sold by the kilo or litre, and a bare count", () => {
    expect(detectNetContent("Queso cremoso x kg")).toEqual({ quantity: 1000, unit: "g" });
    expect(detectNetContent("Carne picada por kilo")).toEqual({ quantity: 1000, unit: "g" });
    expect(detectNetContent("Vino suelto x litro")).toEqual({ quantity: 1000, unit: "ml" });
    expect(detectNetContent("Huevos x12")).toEqual({ quantity: 12, unit: "u" });
    expect(detectNetContent("Huevos x 30")).toEqual({ quantity: 30, unit: "u" });
  });

  it("prefers a weight or volume over a count, and the first one otherwise", () => {
    expect(detectNetContent("Alfajores 6 u 300 g")).toEqual({ quantity: 300, unit: "g" });
    expect(detectNetContent("Mermelada 454g frasco 500ml")).toEqual({ quantity: 454, unit: "g" });
  });

  it("ignores numbers that are part of a word, a code or another quantity", () => {
    expect(detectNetContent("Leche entera")).toBeUndefined();
    expect(detectNetContent("Pañales talle G")).toBeUndefined();
    expect(detectNetContent("Artículo A1500g")).toBeUndefined();
    expect(detectNetContent("Toalla 500 grande")).toBeUndefined();
    expect(detectNetContent("Lote 12.500 g")).toBeUndefined();
    expect(detectNetContent("Gaseosa 0,5 g")).toBeUndefined();
    expect(detectNetContent("Estante x 2m")).toBeUndefined();
  });
});

describe("parsePriceToCents", () => {
  it("accepts integers and up to two decimals with either separator", () => {
    expect(parsePriceToCents("1850")).toBe(185_000);
    expect(parsePriceToCents("1850.5")).toBe(185_050);
    expect(parsePriceToCents("1850,50")).toBe(185_050);
    expect(parsePriceToCents(" 0,99 ")).toBe(99);
    expect(parsePriceToCents(".5")).toBe(50);
  });

  it("treats dots as thousands separators when a comma is present", () => {
    expect(parsePriceToCents("1.234,56")).toBe(123_456);
    expect(parsePriceToCents("1.234.567,8")).toBe(123_456_780);
  });

  it("rejects malformed thousands grouping instead of guessing a price", () => {
    expect(parsePriceToCents("12.34,56")).toBeUndefined();
    expect(parsePriceToCents("1..234,56")).toBeUndefined();
    expect(parsePriceToCents("1.2345,67")).toBeUndefined();
    expect(parsePriceToCents(".234,56")).toBeUndefined();
    expect(parsePriceToCents("1,2,3")).toBeUndefined();
    // Well-formed groups and ungrouped digits both stay valid.
    expect(parsePriceToCents("1.234,56")).toBe(123_456);
    expect(parsePriceToCents("1234,56")).toBe(123_456);
    expect(parsePriceToCents(",50")).toBe(50);
  });

  it("rejects empty, non-positive, three-decimal and ambiguous input", () => {
    expect(parsePriceToCents("")).toBeUndefined();
    expect(parsePriceToCents("   ")).toBeUndefined();
    expect(parsePriceToCents("0")).toBeUndefined();
    expect(parsePriceToCents("-5")).toBeUndefined();
    expect(parsePriceToCents("1.234")).toBeUndefined();
    expect(parsePriceToCents("12.345,678")).toBeUndefined();
    expect(parsePriceToCents("abc")).toBeUndefined();
    expect(parsePriceToCents("5e2")).toBeUndefined();
  });

  it("keeps large amounts exact as integer cents", () => {
    // 9999980000.03 pesos is not representable in binary floating point:
    // (cents / 100) * 100 drifts by ~1e-4, so the integer cents must be what
    // crosses the server boundary, never a pesos float.
    expect(parsePriceToCents("9999980000.03")).toBe(999_998_000_003);
    expect(parsePriceToCents("9.999.980.000,03")).toBe(999_998_000_003);
  });

  it("parses up to the shared maximum; callers compare against it", () => {
    expect(parsePriceToCents("9999999999.99")).toBe(MAX_AMOUNT_CENTS);
    expect(parsePriceToCents("10000000000")).toBeGreaterThan(MAX_AMOUNT_CENTS);
  });

  it("round-trips the edit-field text", () => {
    expect(centsToPriceInput(185_050)).toBe("1850,50");
    expect(parsePriceToCents(centsToPriceInput(185_050))).toBe(185_050);
  });
});

describe("voucher and date strings", () => {
  it("pads the voucher as PPPP-NNNNNNNN", () => {
    expect(formatVoucher(1, 42)).toBe("0001-00000042");
  });

  it("turns yyyymmdd into dd/mm/yyyy and leaves anything else alone", () => {
    expect(formatYyyymmdd("20260815")).toBe("15/08/2026");
    expect(formatYyyymmdd("2026-08-15")).toBe("2026-08-15");
  });

  it("dates in Buenos Aires (UTC-3), not UTC", () => {
    // 01:00 UTC on the 14th is still 22:00 on the 13th in Buenos Aires.
    const ts = Date.UTC(2020, 9, 14, 1, 0, 0);
    expect(isoDateInBuenosAires(ts)).toBe("2020-10-13");
    expect(yyyymmddInBuenosAires(ts)).toBe("20201013");
  });
});

describe("formatCuit", () => {
  it("prints the 2-8-1 groups, padding a short number", () => {
    expect(formatCuit(20123456789)).toBe("20-12345678-9");
    expect(formatCuit(123456789)).toBe("00-12345678-9");
  });
});
