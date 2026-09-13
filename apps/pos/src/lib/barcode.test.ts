import { describe, expect, it } from "vitest";
import {
  barcodeFormat,
  barcodeModules,
  code128Modules,
  ean13Modules,
  isValidEan13,
  quietZoneModules,
} from "./barcode.ts";

describe("quietZoneModules", () => {
  it("follows each symbology's spec", () => {
    expect(quietZoneModules("EAN13")).toEqual({ left: 11, right: 7 });
    expect(quietZoneModules("CODE128")).toEqual({ left: 10, right: 10 });
  });
});

describe("isValidEan13", () => {
  it("accepts real EAN-13 codes", () => {
    // Coca-Cola 2.25L and an Argentine 779-prefixed code.
    expect(isValidEan13("7790895000782")).toBe(true);
    expect(isValidEan13("7791234567898")).toBe(true);
  });

  it("rejects a wrong check digit", () => {
    expect(isValidEan13("7790895000783")).toBe(false);
  });

  it("rejects wrong lengths and non-digits", () => {
    expect(isValidEan13("")).toBe(false);
    expect(isValidEan13("77908950007")).toBe(false);
    expect(isValidEan13("77908950007821")).toBe(false);
    expect(isValidEan13("779089500078a")).toBe(false);
  });
});

describe("barcodeFormat", () => {
  it("uses EAN13 for valid codes", () => {
    expect(barcodeFormat("7790895000782")).toBe("EAN13");
  });

  it("falls back to CODE128 for internal or malformed codes", () => {
    expect(barcodeFormat("1234")).toBe("CODE128");
    expect(barcodeFormat("PROMO-01")).toBe("CODE128");
    // 13 digits but bad checksum: printing it as EAN would alter the code.
    expect(barcodeFormat("7790895000783")).toBe("CODE128");
  });
});

describe("ean13Modules", () => {
  const modules = ean13Modules("7790895000782")!;

  it("is 95 modules with the three guards in place", () => {
    expect(modules).toHaveLength(95);
    expect(modules.startsWith("101")).toBe(true);
    expect(modules.slice(45, 50)).toBe("01010");
    expect(modules.endsWith("101")).toBe(true);
  });

  it("encodes the left half with the parity key of the first digit", () => {
    // First digit 7 → key LGLGLG; second digit 7 as L-code is 0111011.
    expect(modules.slice(3, 10)).toBe("0111011");
    // Third digit 9 as G-code: reverse(complement(L9)) = reverse(1110100).
    expect(modules.slice(10, 17)).toBe("0010111");
  });

  it("encodes the right half as R-codes (complement of L)", () => {
    // Last digit (check digit 2): complement of 0010011.
    expect(modules.slice(85, 92)).toBe("1101100");
  });

  it("returns null for codes that are not valid EAN-13", () => {
    expect(ean13Modules("7790895000783")).toBeNull();
    expect(ean13Modules("1234")).toBeNull();
  });
});

describe("code128Modules", () => {
  it("packs an even digit string into code set C", () => {
    // StartC + two digit pairs + check + stop = 4 × 11 + 13 modules.
    const modules = code128Modules("1234")!;
    expect(modules).toHaveLength(57);
    // Start C is widths 211232 → 11 0 1 00 111 00.
    expect(modules.startsWith("11010011100")).toBe(true);
    // Stop is widths 2331112 → 11 000 111 0 1 0 11.
    expect(modules.endsWith("1100011101011")).toBe(true);
  });

  it("mixes sets B and C for text with a digit tail", () => {
    // StartB + "PROMO-" (6) + SwitchC + "01" + check + stop.
    expect(code128Modules("PROMO-01")).toHaveLength(10 * 11 + 13);
  });

  it("encodes a short odd digit run without wasting symbols", () => {
    // Five symbols before the stop, same as pure set B.
    expect(code128Modules("123")).toHaveLength(5 * 11 + 13);
  });

  it("rejects empty and non-ASCII input", () => {
    expect(code128Modules("")).toBeNull();
    expect(code128Modules("caña")).toBeNull();
  });

  it("every symbol starts with a bar and ends with a space (except stop)", () => {
    const modules = code128Modules("ABC-123456")!;
    expect(/^1/.test(modules)).toBe(true);
    expect(/11$/.test(modules)).toBe(true);
    expect((modules.length - 13) % 11).toBe(0);
  });
});

describe("barcodeModules", () => {
  it("routes to the right symbology", () => {
    expect(barcodeModules("7790895000782")).toHaveLength(95);
    expect(barcodeModules("1234")).toHaveLength(57);
  });
});
