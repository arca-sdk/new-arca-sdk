import { describe, expect, it } from "vitest";
import {
  centsToPriceInput,
  formatArs,
  formatCents,
  formatCuit,
  formatGrams,
  formatVoucher,
  formatYyyymmdd,
  isoDateInBuenosAires,
  MAX_AMOUNT_CENTS,
  parsePriceToCents,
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

describe("formatGrams", () => {
  it("shows grams below a kilo and kilos from there on", () => {
    expect(formatGrams(500)).toBe("500 g");
    expect(formatGrams(999)).toBe("999 g");
    expect(formatGrams(1000)).toBe("1 kg");
    expect(formatGrams(1250)).toBe("1,25 kg");
    expect(formatGrams(2_275)).toBe("2,275 kg");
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
