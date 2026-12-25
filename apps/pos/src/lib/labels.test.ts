import { describe, expect, it } from "vitest";
import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import {
  addOneCopy,
  chunkIntoPages,
  CUSTOM_LABEL_LIMITS_MM,
  CUSTOM_PRESET_KEY,
  customSheetPreset,
  customSizeProblem,
  formatMm,
  formatSheetGrid,
  labelDataChanged,
  labelLayout,
  labelPriceText,
  labelSafeInsets,
  PRINTER_SAFE_MARGIN_MM,
  MAX_COPIES,
  MAX_PICKED_PRODUCTS,
  MIN_PRICE_PT,
  nameOnlyLabelPt,
  formatPricePt,
  parseMm,
  pickOneOfEach,
  readPricePt,
  setPickCount,
  presetByKey,
  SHEET_PRESETS,
  sheetPresetFor,
  type SheetPreset,
} from "./labels.ts";

/* Inter Display Black's digits as Chromium sets them, in em, unrounded:
   measured from @fontsource-variable/inter's inter-latin-opsz-normal.woff2
   at weight 900 and "opsz" 32, what .label-price sets. A change to that
   font means measuring these again, and labelLayout's widths with them. */
const INTER_DISPLAY_DIGIT_EM: Record<string, number> = {
  "0": 0.6816,
  "1": 0.4131,
  "2": 0.6304,
  "3": 0.6377,
  "4": 0.6904,
  "5": 0.6201,
  "6": 0.6455,
  "7": 0.5791,
  "8": 0.6416,
  "9": 0.6455,
};

/**
 * How wide the label prints `priceText` at `pricePt`, in mm: the "$" in Inter
 * Display Bold (0,6523 em) at 0,4 of the price and its 0,1 em gap, the digits,
 * and the separators (0,2656 em).
 */
function printedPriceMm(priceText: string, pricePt: number): number {
  let em = 0.4 * 0.6523 + 0.1;
  for (const char of priceText) em += INTER_DISPLAY_DIGIT_EM[char] ?? 0.2656;
  return em * pricePt * (25.4 / 72);
}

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
  it("shows the total and the grid in rows × columns order", () => {
    expect(formatSheetGrid(presetByKey("a4-65"))).toBe(
      "65 por hoja · 13\u00a0filas × 5\u00a0columnas",
    );
    const single = customSheetPreset({ widthMm: 200, heightMm: 287 });
    expect(formatSheetGrid(single)).toBe("1 por hoja · 1\u00a0fila × 1\u00a0columna");
  });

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

describe("custom sheets", () => {
  const { minWidth, maxWidth, minHeight, maxHeight } = CUSTOM_LABEL_LIMITS_MM;

  it("reads millimetres with a comma or a point, and nothing else", () => {
    expect(parseMm("45,5")).toBe(45.5);
    expect(parseMm(" 45.5 ")).toBe(45.5);
    expect(parseMm("28")).toBe(28);
    expect(parseMm("45.55")).toBe(45.6);
    expect(parseMm("")).toBeUndefined();
    expect(parseMm("-5")).toBeUndefined();
    expect(parseMm("4,5,5")).toBeUndefined();
    expect(parseMm("5 cm")).toBeUndefined();
    expect(formatMm(45.5)).toBe("45,5");
    expect(formatMm(28)).toBe("28");
  });

  it("refuses a label the type or the page can't take", () => {
    expect(customSizeProblem({ widthMm: 50, heightMm: 30 })).toBeUndefined();
    expect(customSizeProblem({ widthMm: minWidth, heightMm: minHeight })).toBeUndefined();
    expect(customSizeProblem({ widthMm: maxWidth, heightMm: maxHeight })).toBeUndefined();
    expect(customSizeProblem({ widthMm: minWidth - 0.1, heightMm: 30 })).toMatch(/ancho/);
    expect(customSizeProblem({ widthMm: maxWidth + 0.1, heightMm: 30 })).toMatch(/ancho/);
    expect(customSizeProblem({ widthMm: 50, heightMm: minHeight - 0.1 })).toMatch(/alto/);
    expect(customSizeProblem({ widthMm: 50, heightMm: maxHeight + 0.1 })).toMatch(/alto/);
  });

  it("fits as many cells as the printable area takes, centred", () => {
    const preset = customSheetPreset({ widthMm: 50, heightMm: 30 });
    expect(preset.key).toBe(CUSTOM_PRESET_KEY);
    expect(preset.name).toBe("Personalizado (50 × 30 mm)");
    expect([preset.cols, preset.rows]).toEqual([4, 9]);
    expect(preset.marginXMm).toBe(5);
    expect(preset.marginYMm).toBe(13.5);
    expect([preset.gapXMm, preset.gapYMm]).toEqual([0, 0]);
    /* Three 66,6 mm cells are 199,8 mm: float noise must not make them two. */
    expect(customSheetPreset({ widthMm: 66.6, heightMm: 30 }).cols).toBe(3);
  });

  it("keeps every cell inside the page and out of the printer's margin", () => {
    const sizes = [
      { widthMm: minWidth, heightMm: minHeight },
      { widthMm: maxWidth, heightMm: maxHeight },
      { widthMm: 38.1, heightMm: 21.2 },
      { widthMm: 70, heightMm: 37 },
      { widthMm: 100.5, heightMm: 143.5 },
    ];
    for (const size of sizes) {
      const p = customSheetPreset(size);
      const label = `${size.widthMm} × ${size.heightMm}`;
      expect(p.cols, label).toBeGreaterThanOrEqual(1);
      expect(p.rows, label).toBeGreaterThanOrEqual(1);
      expect(p.marginXMm, label).toBeGreaterThanOrEqual(PRINTER_SAFE_MARGIN_MM);
      expect(p.marginYMm, label).toBeGreaterThanOrEqual(PRINTER_SAFE_MARGIN_MM);
      expect(2 * p.marginXMm + p.cols * p.labelWidthMm, label).toBeCloseTo(210);
      expect(2 * p.marginYMm + p.rows * p.labelHeightMm, label).toBeCloseTo(297);
      for (let i = 0; i < p.cols * p.rows; i++) {
        expect(labelSafeInsets(p, i), `${label} cell ${i}`).toEqual({
          topMm: 0,
          rightMm: 0,
          bottomMm: 0,
          leftMm: 0,
        });
      }
    }
  });

  it("fits every line of the smallest label, price largest", () => {
    const p = customSheetPreset({ widthMm: minWidth, heightMm: minHeight });
    const l = labelLayout(p, "5.900");
    const mm =
      ((l.namePt + 2 * l.detailPt + l.codePt) * 1.25 + l.pricePt) * (25.4 / 72) +
      l.barcodeHeightMm +
      2;
    expect(mm).toBeLessThanOrEqual(p.labelHeightMm);
    expect(l.pricePt).toBeGreaterThan(l.namePt);
    expect(printedPriceMm("5.900", l.pricePt)).toBeLessThanOrEqual(p.labelWidthMm - 4);
  });

  it("names a preset or the custom sheet by the select's value", () => {
    const custom = { widthMm: 60, heightMm: 40 };
    expect(sheetPresetFor("a4-40", custom).key).toBe("a4-40");
    expect(sheetPresetFor(CUSTOM_PRESET_KEY, custom).labelWidthMm).toBe(60);
    expect(sheetPresetFor("nope", custom).key).toBe(SHEET_PRESETS[0].key);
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

  it("adds one more label per scan, up to the most copies", () => {
    const twice = addOneCopy(addOneCopy(new Map(), product(1)), product(1));
    expect(twice.get("p1")?.count).toBe(2);
    const most = setPickCount(twice, product(1), String(MAX_COPIES));
    expect(addOneCopy(most, product(1)).get("p1")?.count).toBe(MAX_COPIES);
  });

  it("stops at the most products one round can take", () => {
    expect(full.size).toBe(MAX_PICKED_PRODUCTS);
    expect(pickOneOfEach(full, [product(9999)]).size).toBe(MAX_PICKED_PRODUCTS);
    expect(setPickCount(full, product(9999), "1")).toBe(full);
    expect(addOneCopy(full, product(9999))).toBe(full);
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
    expect(printedPriceMm("1.234.567,50", long.pricePt)).toBeLessThanOrEqual(
      preset.labelWidthMm - 4,
    );
  });

  it("fits the price in the label's width as Inter Display prints it", () => {
    for (const preset of SHEET_PRESETS) {
      /* The edge columns lose the most room to the printer's margin. */
      const insetMm = Math.max(
        ...Array.from({ length: preset.cols }, (_, i) => {
          const insets = labelSafeInsets(preset, i);
          return insets.leftMm + insets.rightMm;
        }),
      );
      for (const price of ["5.900", "10.000", "88.888", "100.000", "1.234.567,50"]) {
        const { pricePt } = labelLayout(preset, price);
        expect(printedPriceMm(price, pricePt), `${preset.key} ${price}`).toBeLessThanOrEqual(
          preset.labelWidthMm - 4 - insetMm,
        );
      }
    }
  });

  it("keeps a five-digit price at the size of a four-digit one", () => {
    /* In Inter's text cut, "12.500" would have to shrink on these cells. */
    const preset = presetByKey("a4-plain-36");
    expect(labelLayout(preset, "12.500").pricePt).toBe(labelLayout(preset, "5.900").pricePt);
  });

  it("prints the price without the sign, with or without the thousands dot", () => {
    expect(labelPriceText(590000, true)).toBe("5.900");
    expect(labelPriceText(590000, false)).toBe("5900");
    expect(labelPriceText(12500000, false)).toBe("125000");
    expect(labelPriceText(99900, false)).toBe("999");
    /* The comma is the cents, not a separator: it stays. */
    expect(labelPriceText(123456750, true)).toBe("1.234.567,50");
    expect(labelPriceText(123456750, false)).toBe("1234567,50");
  });

  it("prints a long price larger without the thousands dot", () => {
    const preset = presetByKey("a4-plain-36");
    const withDot = labelLayout(preset, labelPriceText(12500000, true));
    const withoutDot = labelLayout(preset, labelPriceText(12500000, false));
    expect(withoutDot.pricePt).toBeGreaterThan(withDot.pricePt);
    expect(printedPriceMm("125000", withoutDot.pricePt)).toBeLessThanOrEqual(
      preset.labelWidthMm - 4,
    );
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

  it("prints the price at the size the cashier picked", () => {
    for (const preset of SHEET_PRESETS) {
      const auto = labelLayout(preset, "5.900");
      const picked = labelLayout(preset, "5.900", 12.5);
      expect(picked.pricePt, preset.key).toBe(12.5);
      /* Only the price changes. */
      expect({ ...picked, pricePt: auto.pricePt }, preset.key).toEqual(auto);
    }
  });

  it("shrinks a price too large for the label to fit, like the automatic size", () => {
    for (const preset of SHEET_PRESETS) {
      for (const price of ["5.900", "1.234.567,50"]) {
        const auto = labelLayout(preset, price);
        expect(labelLayout(preset, price, 1000).pricePt, preset.key).toBe(auto.pricePt);
        expect(labelLayout(preset, price, auto.pricePt + 0.5).pricePt, preset.key).toBe(
          auto.pricePt,
        );
      }
    }
  });

  it("reads the size the cashier types, empty as the automatic one", () => {
    expect(readPricePt("24")).toEqual({ ok: true, pt: 24 });
    expect(readPricePt(" 24,5 ")).toEqual({ ok: true, pt: 24.5 });
    expect(readPricePt("24.55")).toEqual({ ok: true, pt: 24.6 });
    expect(readPricePt(String(MIN_PRICE_PT))).toEqual({ ok: true, pt: MIN_PRICE_PT });
    expect(readPricePt("1000")).toEqual({ ok: true, pt: 1000 });
    expect(readPricePt("")).toEqual({ ok: true, pt: undefined });
    expect(readPricePt("  ")).toEqual({ ok: true, pt: undefined });
    expect(formatPricePt(24.5)).toBe("24,5");
    expect(readPricePt(formatPricePt(24.5))).toEqual({ ok: true, pt: 24.5 });
  });

  it("refuses a size that isn't a number or is too small, saying why", () => {
    for (const raw of ["24 pt", "-5", "abc", "4,5,5"]) {
      const entry = readPricePt(raw);
      expect(entry.ok, raw).toBe(false);
      if (!entry.ok) expect(entry.problem, raw).toMatch(/puntos/);
    }
    /* 7,96 rounds to 8, but what was typed is under the minimum. */
    for (const raw of [String(MIN_PRICE_PT - 1), "7,96", "7.99"]) {
      const small = readPricePt(raw);
      expect(small.ok, raw).toBe(false);
      if (!small.ok) expect(small.problem, raw).toMatch(/al menos/);
    }
    expect(readPricePt("8,04")).toEqual({ ok: true, pt: 8 });
  });
});

describe("nameOnlyLabelPt", () => {
  const MM_PER_PT = 25.4 / 72;
  /** What a line of bold capitals is sized as: 0,78 em a letter (M 0,9, W 1), 0,3 a space. */
  const letterEm: Record<string, number> = { " ": 0.3, M: 0.9, W: 1 };
  const lineMm = (text: string, pt: number) =>
    [...text].reduce((em, char) => em + (letterEm[char] ?? 0.78), 0) *
    pt *
    MM_PER_PT;
  /** The room inside the padding of the cell that loses the most to the printer's margin. */
  const room = (preset: SheetPreset) => {
    let x = 0;
    let y = 0;
    for (let i = 0; i < preset.cols * preset.rows; i++) {
      const inset = labelSafeInsets(preset, i);
      x = Math.max(x, inset.leftMm + inset.rightMm);
      y = Math.max(y, inset.topMm + inset.bottomMm);
    }
    return { widthMm: preset.labelWidthMm - 4 - x, heightMm: preset.labelHeightMm - 2 - y };
  };

  it("sets a one-word name as wide as the cell takes, inside its height", () => {
    for (const preset of SHEET_PRESETS) {
      const { widthMm, heightMm } = room(preset);
      const pt = nameOnlyLabelPt(preset, "POLLO");
      expect(lineMm("POLLO", pt), preset.key).toBeLessThanOrEqual(widthMm);
      expect(pt * 1.25 * MM_PER_PT, preset.key).toBeLessThanOrEqual(heightMm);
      /* Half a point more would not fit the width or the height. */
      const wider = lineMm("POLLO", pt + 0.5) > widthMm;
      const taller = (pt + 0.5) * 1.25 * MM_PER_PT > heightMm;
      expect(wider || taller, preset.key).toBe(true);
    }
  });

  it("wraps a longer name onto more lines before shrinking it", () => {
    const preset = presetByKey("a4-65");
    const { widthMm, heightMm } = room(preset);
    const pt = nameOnlyLabelPt(preset, "POLLO ENTERO");
    /* On one line it could not pass ≈ 11 pt; on two, each fits at 20. */
    expect(lineMm("POLLO ENTERO", pt)).toBeGreaterThan(widthMm);
    expect(lineMm("ENTERO", pt)).toBeLessThanOrEqual(widthMm);
    expect(2 * pt * 1.25 * MM_PER_PT).toBeLessThanOrEqual(heightMm);
    expect(pt).toBeGreaterThanOrEqual(20);
  });

  it("is larger than the name on a label with a price, and never grows with the name", () => {
    for (const preset of SHEET_PRESETS) {
      const pt = nameOnlyLabelPt(preset, "PECHUGA DE POLLO SIN HUESO");
      expect(pt, preset.key).toBeGreaterThanOrEqual(
        2 * labelLayout(preset, "5.900").namePt,
      );
      expect(nameOnlyLabelPt(preset, "POLLO"), preset.key).toBeGreaterThanOrEqual(pt);
    }
  });

  it("never splits a word to set it larger", () => {
    for (const preset of SHEET_PRESETS) {
      const { widthMm } = room(preset);
      const pt = nameOnlyLabelPt(preset, "ALMENDRA");
      expect(lineMm("ALMENDRA", pt), preset.key).toBeLessThanOrEqual(widthMm);
      expect(lineMm("ALMENDRA", pt + 0.5), preset.key).toBeGreaterThan(widthMm);
    }
  });

  it("goes below the smallest size of a priced label before cutting a long name", () => {
    const preset = customSheetPreset({ widthMm: 25, heightMm: 17 });
    const { widthMm, heightMm } = room(preset);
    const name = Array.from({ length: 12 }, () => "POLLO").join(" ");
    const pt = nameOnlyLabelPt(preset, name);
    expect(pt).toBeLessThan(6);
    expect(pt).toBeGreaterThanOrEqual(4.5);
    /* Greedy wrap at the spaces, as the label sets it. */
    let lines = 1;
    let line = "";
    for (const word of name.split(" ")) {
      const joined = line === "" ? word : `${line} ${word}`;
      if (lineMm(joined, pt) <= widthMm) line = joined;
      else {
        lines++;
        line = word;
      }
    }
    expect(lines * pt * 1.25 * MM_PER_PT).toBeLessThanOrEqual(heightMm);
  });

  it("gives W and M, wider than other capitals, room of their own", () => {
    for (const preset of SHEET_PRESETS) {
      const { widthMm } = room(preset);
      const pt = nameOnlyLabelPt(preset, "wwww");
      /* W is ≈ 0,94 em in Arial Bold, so a line of them must fit at 1 em each. */
      expect(4 * pt * MM_PER_PT, preset.key).toBeLessThanOrEqual(widthMm);
      expect(nameOnlyLabelPt(preset, "MMMM"), preset.key).toBeLessThan(
        nameOnlyLabelPt(preset, "NNNN"),
      );
    }
  });

  it("breaks a word longer than a line inside the cell", () => {
    const preset = presetByKey("a4-65");
    const { widthMm, heightMm } = room(preset);
    const word = "X".repeat(60);
    const pt = nameOnlyLabelPt(preset, word);
    const perLine = Math.floor(widthMm / (0.78 * pt * MM_PER_PT));
    const lines = Math.ceil(word.length / perLine);
    expect(lines * pt * 1.25 * MM_PER_PT).toBeLessThanOrEqual(heightMm);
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
