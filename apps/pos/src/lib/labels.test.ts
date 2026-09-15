import { describe, expect, it } from "vitest";
import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import { localDayRange } from "./day.ts";
import {
  chunkIntoPages,
  isLabelPeriodKey,
  labelDataChanged,
  periodStart,
  presetByKey,
  SHEET_PRESETS,
} from "./labels.ts";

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

describe("labelDataChanged", () => {
  const base = { name: "Leche", unitPriceCents: 1000, ivaRateId: 5, weightGrams: 1000 };

  it("ignores fields a label does not print", () => {
    expect(labelDataChanged(base, { ...base })).toBe(false);
  });

  it("treats a missing IVA rate as the default one", () => {
    expect(
      labelDataChanged({ ...base, ivaRateId: undefined }, { ...base, ivaRateId: DEFAULT_IVA_RATE_ID }),
    ).toBe(false);
    expect(labelDataChanged(base, { ...base, ivaRateId: 4 })).toBe(true);
  });

  it("flags a change of name, price or weight", () => {
    expect(labelDataChanged(base, { ...base, name: "Leche entera" })).toBe(true);
    expect(labelDataChanged(base, { ...base, unitPriceCents: 1100 })).toBe(true);
    expect(labelDataChanged(base, { ...base, weightGrams: undefined })).toBe(true);
  });
});

describe("periodStart", () => {
  const today = "2026-09-14";
  const midnight = (isoDate: string) => localDayRange(isoDate).from;

  it("starts day periods at local midnight, counting today as a day", () => {
    expect(periodStart("today", { today })).toBe(midnight("2026-09-14"));
    expect(periodStart("7d", { today })).toBe(midnight("2026-09-08"));
    expect(periodStart("30d", { today })).toBe(midnight("2026-08-16"));
  });

  it("uses the last print as the cutoff, and none while nothing was printed", () => {
    expect(periodStart("since-print", { today, printedAt: 1234 })).toBe(1234);
    expect(periodStart("since-print", { today })).toBeUndefined();
  });

  it("starts at the chosen date and has no cutoff without a valid one", () => {
    expect(periodStart("from", { today, from: "2026-09-01" })).toBe(midnight("2026-09-01"));
    expect(periodStart("from", { today, from: "" })).toBeUndefined();
    expect(periodStart("from", { today, from: "2026-02-30" })).toBeUndefined();
    expect(periodStart("all", { today })).toBeUndefined();
  });
});

describe("isLabelPeriodKey", () => {
  it("accepts the listed keys only", () => {
    expect(isLabelPeriodKey("since-print")).toBe(true);
    expect(isLabelPeriodKey("yesterday")).toBe(false);
  });
});
