import { describe, expect, it } from "vitest";
import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import { localDayRange } from "@arca-sdk/core/format";
import {
  chunkIntoPages,
  isLabelPeriodKey,
  labelDataChanged,
  labelFilterFor,
  labelLayout,
  labelSafeInsets,
  PRINTER_SAFE_MARGIN_MM,
  MAX_COPIES,
  MAX_PICKED_PRODUCTS,
  pickOneOfEach,
  setPickCount,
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
  const base = {
    name: "Leche",
    unitPriceCents: 1000,
    ivaRateId: 5,
    netContent: { quantity: 1000, unit: "g" as const },
  };

  it("ignores fields a label does not print", () => {
    expect(labelDataChanged(base, { ...base })).toBe(false);
  });

  it("treats a missing IVA rate as the default one", () => {
    expect(
      labelDataChanged({ ...base, ivaRateId: undefined }, { ...base, ivaRateId: DEFAULT_IVA_RATE_ID }),
    ).toBe(false);
    expect(labelDataChanged(base, { ...base, ivaRateId: 4 })).toBe(true);
  });

  it("flags a change of name, price or content", () => {
    expect(labelDataChanged(base, { ...base, name: "Leche entera" })).toBe(true);
    expect(labelDataChanged(base, { ...base, unitPriceCents: 1100 })).toBe(true);
    expect(labelDataChanged(base, { ...base, netContent: undefined })).toBe(true);
    expect(
      labelDataChanged(base, { ...base, netContent: { quantity: 1000, unit: "ml" } }),
    ).toBe(true);
  });

  it("reads the legacy weight as the same content in grams", () => {
    const { netContent, ...legacy } = base;
    expect(labelDataChanged({ ...legacy, weightGrams: 1000 }, base)).toBe(false);
    // The catalog form drops the legacy field on save; that alone is no change.
    expect(
      labelDataChanged({ ...legacy, weightGrams: 1000 }, { ...base, weightGrams: undefined }),
    ).toBe(false);
  });
});

describe("labelFilterFor", () => {
  const today = "2026-09-14";
  const midnight = (isoDate: string) => localDayRange(isoDate).from;

  it("starts day periods at local midnight, counting today as a day", () => {
    expect(labelFilterFor("today", { today })).toEqual({ since: midnight("2026-09-14") });
    expect(labelFilterFor("7d", { today })).toEqual({ since: midnight("2026-09-08") });
    expect(labelFilterFor("30d", { today })).toEqual({ since: midnight("2026-08-16") });
  });

  it("asks for the pending queue, or for everything", () => {
    expect(labelFilterFor("pending", { today })).toEqual({ pendingOnly: true });
    expect(labelFilterFor("all", { today })).toEqual({});
  });

  it("starts at the chosen date and is not ready without a valid one", () => {
    expect(labelFilterFor("from", { today, from: "2026-09-01" })).toEqual({
      since: midnight("2026-09-01"),
    });
    expect(labelFilterFor("from", { today, from: "" })).toBeNull();
    expect(labelFilterFor("from", { today })).toBeNull();
    expect(labelFilterFor("from", { today, from: "2026-02-30" })).toBeNull();
  });
});

describe("isLabelPeriodKey", () => {
  it("accepts the listed keys only", () => {
    expect(isLabelPeriodKey("pending")).toBe(true);
    expect(isLabelPeriodKey("yesterday")).toBe(false);
  });
});

describe("picks", () => {
  const product = (n: number) => ({ _id: `p${n}`, name: `Producto ${n}` });
  const full = pickOneOfEach(
    new Map(),
    Array.from({ length: MAX_PICKED_PRODUCTS }, (_, n) => product(n)),
  );

  it("sets, clamps and removes a product's copies", () => {
    let picks = setPickCount(new Map(), product(1), "3");
    expect(picks.get("p1")?.count).toBe(3);
    picks = setPickCount(picks, product(1), "5000");
    expect(picks.get("p1")?.count).toBe(MAX_COPIES);
    expect(setPickCount(picks, product(1), "").size).toBe(0);
    expect(setPickCount(picks, product(1), "0").size).toBe(0);
    expect(setPickCount(picks, product(1), "1.5").size).toBe(0);
  });

  it("picks one label of each product that has none yet", () => {
    const picks = setPickCount(new Map(), product(1), "4");
    const next = pickOneOfEach(picks, [product(1), product(2), product(3)]);
    expect([...next.values()].map((pick) => pick.count)).toEqual([4, 1, 1]);
  });

  it("stops at the most products one round can take", () => {
    expect(full.size).toBe(MAX_PICKED_PRODUCTS);
    expect(pickOneOfEach(full, [product(9999)]).size).toBe(MAX_PICKED_PRODUCTS);
    expect(setPickCount(full, product(9999), "1")).toBe(full);
    // A product already picked can still change or drop its count.
    expect(setPickCount(full, product(0), "2").get("p0")?.count).toBe(2);
    expect(setPickCount(full, product(0), "").size).toBe(MAX_PICKED_PRODUCTS - 1);
  });
});

describe("labelLayout", () => {
  it("makes the price the largest type on every sheet", () => {
    for (const preset of SHEET_PRESETS) {
      const layout = labelLayout(preset, "5.900");
      expect(layout.pricePt, preset.key).toBeGreaterThanOrEqual(2.5 * layout.namePt);
    }
  });

  it("keeps the barcode a thin strip", () => {
    for (const preset of SHEET_PRESETS) {
      const layout = labelLayout(preset, "5.900");
      expect(layout.barcodeHeightMm, preset.key).toBeLessThanOrEqual(
        preset.labelHeightMm / 6,
      );
    }
  });

  it("shrinks a long price to the label's width", () => {
    const preset = presetByKey("a4-65");
    const short = labelLayout(preset, "5.900");
    const long = labelLayout(preset, "1.234.567,50");
    expect(long.pricePt).toBeLessThan(short.pricePt);
    /* 12 characters: 9 digits and 3 separators, plus the "$". */
    const widthEm = 9 * 0.6 + 3 * 0.3 + 0.4 * 0.6 + 0.1;
    const widthMm = long.pricePt * widthEm * (25.4 / 72);
    expect(widthMm).toBeLessThanOrEqual(preset.labelWidthMm - 4);
  });

  it("fits every line in the label's height", () => {
    for (const preset of SHEET_PRESETS) {
      const l = labelLayout(preset, "5.900");
      const mm =
        ((l.namePt + 2 * l.detailPt + l.codePt) * 1.25 + l.pricePt) * (25.4 / 72) +
        l.barcodeHeightMm +
        2;
      expect(mm, preset.key).toBeLessThanOrEqual(preset.labelHeightMm);
    }
  });
});

describe("labelSafeInsets", () => {
  it("keeps the content of every cell out of the printer's margin", () => {
    for (const preset of SHEET_PRESETS) {
      for (let index = 0; index < preset.cols * preset.rows; index++) {
        const col = index % preset.cols;
        const row = Math.floor(index / preset.cols);
        const insets = labelSafeInsets(preset, index);
        const left =
          preset.marginXMm + col * (preset.labelWidthMm + preset.gapXMm);
        const top =
          preset.marginYMm + row * (preset.labelHeightMm + preset.gapYMm);
        const where = `${preset.key} #${index}`;
        const safe = PRINTER_SAFE_MARGIN_MM - 1e-9;
        expect(left + 2 + insets.leftMm, where).toBeGreaterThanOrEqual(safe);
        expect(top + 1 + insets.topMm, where).toBeGreaterThanOrEqual(safe);
        expect(
          210 - (left + preset.labelWidthMm) + 2 + insets.rightMm,
          where,
        ).toBeGreaterThanOrEqual(safe);
        expect(
          297 - (top + preset.labelHeightMm) + 1 + insets.bottomMm,
          where,
        ).toBeGreaterThanOrEqual(safe);
      }
    }
  });

  it("only pads the cells on the edge of a sheet without margins", () => {
    const none = { topMm: 0, rightMm: 0, bottomMm: 0, leftMm: 0 };
    expect(labelSafeInsets(presetByKey("a4-plain-36"), 0)).toEqual(none);
    const preset = presetByKey("a4-40");
    expect(labelSafeInsets(preset, 0)).toEqual({ ...none, topMm: 4, leftMm: 3 });
    expect(labelSafeInsets(preset, preset.cols + 1)).toEqual(none);
  });
});
