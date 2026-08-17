import { describe, expect, it } from "vitest";
import { computeInvoiceAmounts } from "@arca-sdk/core/invoice";
import {
  barcodeFormat,
  chunkIntoPages,
  isValidEan13,
  netPriceCents,
  presetByKey,
  SHEET_PRESETS,
} from "./labels.ts";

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

describe("netPriceCents", () => {
  it("removes 21% IVA the same way the invoice math does", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 21_000, quantity: 1, ivaRateId: 5 }],
      "A",
    );
    expect(netPriceCents(21_000, 5)).toBe(amounts.netCents);
    expect(netPriceCents(21_000, 5)).toBe(17_355);
  });

  it("defaults a missing rate id to 21%", () => {
    expect(netPriceCents(21_000, undefined)).toBe(17_355);
  });

  it("handles 10,5% products", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 22_100, quantity: 1, ivaRateId: 4 }],
      "A",
    );
    expect(netPriceCents(22_100, 4)).toBe(amounts.netCents);
    expect(netPriceCents(22_100, 4)).toBe(20_000);
  });
});

describe("chunkIntoPages", () => {
  it("splits labels into full sheets plus a remainder", () => {
    const pages = chunkIntoPages([1, 2, 3, 4, 5], 2);
    expect(pages).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("returns no pages for an empty selection", () => {
    expect(chunkIntoPages([], 65)).toEqual([]);
  });
});

describe("presets", () => {
  it("grids fit inside an A4 page (210 × 297 mm)", () => {
    for (const p of SHEET_PRESETS) {
      const width = 2 * p.marginXMm + p.cols * p.labelWidthMm + (p.cols - 1) * p.gapXMm;
      const height = 2 * p.marginYMm + p.rows * p.labelHeightMm + (p.rows - 1) * p.gapYMm;
      expect(width, `${p.key} width`).toBeLessThanOrEqual(210);
      expect(height, `${p.key} height`).toBeLessThanOrEqual(297);
    }
  });

  it("falls back to the first preset for an unknown key", () => {
    expect(presetByKey("a4-40").key).toBe("a4-40");
    expect(presetByKey("nope").key).toBe(SHEET_PRESETS[0].key);
  });
});
