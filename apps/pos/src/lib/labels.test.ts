import { describe, expect, it } from "vitest";
import { computeInvoiceAmounts } from "@arca-sdk/core/invoice";
import {
  chunkIntoPages,
  netPriceCents,
  presetByKey,
  SHEET_PRESETS,
} from "./labels.ts";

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
