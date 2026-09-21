import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import type { NetContent } from "@arca-sdk/core/format";
import { isIsoDate, localDayRange, shiftIsoDate } from "@arca-sdk/core/format";
import { netContentOf } from "./net-content";

/**
 * A4 label sheet layout, for plain paper cut by hand or adhesive sheets.
 * Label cells are absolute millimetres so the printed grid lands on the
 * stickers — the print dialog must be at 100% scale ("sin ajustar a página").
 */
export type SheetPreset = {
  key: string;
  name: string;
  cols: number;
  rows: number;
  labelWidthMm: number;
  labelHeightMm: number;
  /** Left/right page margin. */
  marginXMm: number;
  /** Top/bottom page margin. */
  marginYMm: number;
  /** Horizontal space between label columns. */
  gapXMm: number;
  /** Vertical space between label rows. */
  gapYMm: number;
};

/**
 * Plain A4 paper cut by hand first (the common case), then the A4
 * sticker-sheet formats sold locally (65/40/24 etiquetas).
 */
export const SHEET_PRESETS: SheetPreset[] = [
  {
    /* 4 × 9 = 36 labels; the gaps leave room for the scissors between the
       cut guides, and the 45,5 mm cells fit a full-size EAN-13. */
    key: "a4-plain-36",
    name: "Papel común, 36 por hoja (45,5 × 28 mm)",
    cols: 4,
    rows: 9,
    labelWidthMm: 45.5,
    labelHeightMm: 28,
    marginXMm: 8,
    marginYMm: 6,
    gapXMm: 4,
    gapYMm: 4,
  },
  {
    key: "a4-65",
    name: "65 por hoja (38 × 21,2 mm)",
    cols: 5,
    rows: 13,
    labelWidthMm: 38.1,
    labelHeightMm: 21.2,
    marginXMm: 4.75,
    marginYMm: 10.7,
    gapXMm: 2.5,
    gapYMm: 0,
  },
  {
    key: "a4-40",
    name: "40 por hoja (52,5 × 29,7 mm)",
    cols: 4,
    rows: 10,
    labelWidthMm: 52.5,
    labelHeightMm: 29.7,
    marginXMm: 0,
    marginYMm: 0,
    gapXMm: 0,
    gapYMm: 0,
  },
  {
    key: "a4-24",
    name: "24 por hoja (70 × 37 mm)",
    cols: 3,
    rows: 8,
    labelWidthMm: 70,
    labelHeightMm: 37,
    marginXMm: 0,
    marginYMm: 0.5,
    gapXMm: 0,
    gapYMm: 0,
  },
];

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;

/**
 * The strip along each edge of the page where a printer may not print.
 * Inkjets leave about 3 mm and lasers 4 to 5 mm, so 5 mm covers most of
 * them. The sticker sheets that reach the edge of the page (40 and 24 per
 * sheet) can't move their grid, so the cells on the edge keep their text
 * out of this strip instead (see labelSafeInsets).
 */
export const PRINTER_SAFE_MARGIN_MM = 5;

export type LabelInsets = {
  topMm: number;
  rightMm: number;
  bottomMm: number;
  leftMm: number;
};

/**
 * The extra padding per cell of one axis, [before, after], so the padded
 * content stays PRINTER_SAFE_MARGIN_MM away from the page's edges.
 */
function axisInsets(
  count: number,
  sizeMm: number,
  marginMm: number,
  gapMm: number,
  paddingMm: number,
  pageMm: number,
): [number, number][] {
  return Array.from({ length: count }, (_, i) => {
    const start = marginMm + i * (sizeMm + gapMm);
    const end = pageMm - (start + sizeMm);
    return [
      Math.max(0, PRINTER_SAFE_MARGIN_MM - start - paddingMm),
      Math.max(0, PRINTER_SAFE_MARGIN_MM - end - paddingMm),
    ];
  });
}

function columnInsets(preset: SheetPreset): [number, number][] {
  return axisInsets(
    preset.cols,
    preset.labelWidthMm,
    preset.marginXMm,
    preset.gapXMm,
    LABEL_PADDING_X_MM,
    A4_WIDTH_MM,
  );
}

function rowInsets(preset: SheetPreset): [number, number][] {
  return axisInsets(
    preset.rows,
    preset.labelHeightMm,
    preset.marginYMm,
    preset.gapYMm,
    LABEL_PADDING_Y_MM,
    A4_HEIGHT_MM,
  );
}

/**
 * The padding the cell at `index` of a page adds to the usual one to keep
 * its content inside the printable area. Zero for every cell that isn't on
 * the edge of a sheet without margins.
 */
export function labelSafeInsets(
  preset: SheetPreset,
  index: number,
): LabelInsets {
  const [leftMm, rightMm] = columnInsets(preset)[index % preset.cols];
  const [topMm, bottomMm] =
    rowInsets(preset)[Math.floor(index / preset.cols) % preset.rows];
  return { topMm, rightMm, bottomMm, leftMm };
}

export const DEFAULT_PRESET_KEY = "a4-plain-36";

export function presetByKey(key: string): SheetPreset {
  return SHEET_PRESETS.find((p) => p.key === key) ?? SHEET_PRESETS[0];
}

export function chunkIntoPages<T>(items: T[], perPage: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage));
  }
  return pages;
}

/**
 * The product fields a shelf label prints. A change to any of them makes
 * the label on the shelf stale, so these are the changes the labels page
 * orders and filters by (`products.labelChangedAt`); stock, discounts and
 * the rest of the row don't count.
 */
export type LabelData = {
  name: string;
  unitPriceCents: number;
  /** Absent → the default rate, like everywhere else. */
  ivaRateId?: number;
  netContent?: NetContent;
  /** The legacy weight, read as grams (see net-content.ts). */
  weightGrams?: number;
};

/** Whether a label printed from `before` no longer matches `after`. */
export function labelDataChanged(before: LabelData, after: LabelData): boolean {
  const contentBefore = netContentOf(before);
  const contentAfter = netContentOf(after);
  return (
    before.name !== after.name ||
    before.unitPriceCents !== after.unitPriceCents ||
    (before.ivaRateId ?? DEFAULT_IVA_RATE_ID) !==
      (after.ivaRateId ?? DEFAULT_IVA_RATE_ID) ||
    contentBefore?.quantity !== contentAfter?.quantity ||
    contentBefore?.unit !== contentAfter?.unit
  );
}

/**
 * Which products the labels page lists, by when their label data last
 * changed. "pending" is the label queue: the products whose data changed
 * since a label was last printed for them (`products.labelPending`).
 */
export const LABEL_PERIODS = [
  { key: "pending", label: "Pendientes de imprimir" },
  { key: "today", label: "Hoy" },
  { key: "7d", label: "Últimos 7 días" },
  { key: "30d", label: "Últimos 30 días" },
  { key: "from", label: "Desde una fecha" },
  { key: "all", label: "Todo el catálogo" },
] as const;

export type LabelPeriodKey = (typeof LABEL_PERIODS)[number]["key"];

export const DEFAULT_PERIOD_KEY: LabelPeriodKey = "pending";

export function isLabelPeriodKey(value: string): value is LabelPeriodKey {
  return LABEL_PERIODS.some((period) => period.key === value);
}

/** The arguments products.listProductsForLabels and searchProducts filter by. */
export type LabelFilter = {
  pendingOnly?: boolean;
  /** Products whose label data changed at or after this (ms since epoch). */
  since?: number;
};

/**
 * The query filter for `period`, or null while the period can't be applied
 * yet ("desde una fecha" without a valid date), so no query runs unfiltered
 * in the meantime. Day periods start at local midnight ("últimos 7 días"
 * is today plus the six days before it), so the list doesn't shift as the
 * clock runs.
 */
export function labelFilterFor(
  period: LabelPeriodKey,
  context: {
    /** Today as `YYYY-MM-DD`, local. */
    today: string;
    /** The "from" date as `YYYY-MM-DD`. */
    from?: string;
  },
): LabelFilter | null {
  switch (period) {
    case "pending":
      return { pendingOnly: true };
    case "today":
      return { since: localDayRange(context.today).from };
    case "7d":
      return { since: localDayRange(shiftIsoDate(context.today, -6)).from };
    case "30d":
      return { since: localDayRange(shiftIsoDate(context.today, -29)).from };
    case "from":
      return context.from !== undefined && isIsoDate(context.from)
        ? { since: localDayRange(context.from).from }
        : null;
    case "all":
      return {};
  }
}

/** Most label copies of one product. */
export const MAX_COPIES = 999;

/**
 * Most products picked at once. Bounds what the page subscribes to by id
 * and what one products.markLabelsPrinted call clears; 500 products is
 * eight sheets of 65 labels, plenty for one round of printing.
 */
export const MAX_PICKED_PRODUCTS = 500;

/** A product picked for printing and how many labels of it to print. */
export type LabelPick<T> = { product: T; count: number };

/**
 * The picks with `product` at `raw` copies: an empty or non-positive value
 * removes it, anything else is clamped to MAX_COPIES. A product not picked
 * yet is refused once MAX_PICKED_PRODUCTS are.
 */
export function setPickCount<K, T extends { _id: K }>(
  picks: Map<K, LabelPick<T>>,
  product: T,
  raw: string,
): Map<K, LabelPick<T>> {
  const value = Number(raw);
  const next = new Map(picks);
  if (raw.trim() === "" || !Number.isInteger(value) || value <= 0) {
    next.delete(product._id);
    return next;
  }
  if (!next.has(product._id) && next.size >= MAX_PICKED_PRODUCTS) return picks;
  next.set(product._id, { product, count: Math.min(value, MAX_COPIES) });
  return next;
}

/** The picks plus one label of each of `products` not picked yet, up to MAX_PICKED_PRODUCTS. */
export function pickOneOfEach<K, T extends { _id: K }>(
  picks: Map<K, LabelPick<T>>,
  products: T[],
): Map<K, LabelPick<T>> {
  const next = new Map(picks);
  for (const product of products) {
    if (next.size >= MAX_PICKED_PRODUCTS) break;
    if (!next.has(product._id)) next.set(product._id, { product, count: 1 });
  }
  return next;
}

/* -------------------------------------------------------------------------
 * Label typography. The price is the label: it takes every millimetre the
 * other lines leave free, and the barcode is a thin strip at the bottom
 * (shelf labels are scanned up close, where a truncated symbol reads fine).
 * ------------------------------------------------------------------------- */

const MM_PER_PT = 25.4 / 72;
/** Tailwind's `leading-tight`, which the small lines are set in. */
const TIGHT_LEADING = 1.25;
/** Padding inside the cell, per side. Mirrored by ProductLabel's classes. */
export const LABEL_PADDING_X_MM = 2;
export const LABEL_PADDING_Y_MM = 1;
/** The "$" next to the price, as a fraction of the price's size. */
export const PRICE_SIGN_SCALE = 0.4;
/* Advance widths in em of a bold sans-serif, rounded up so a price never
   overflows: digits are ≈ 0,56 em in Arial/Helvetica Bold, "." and "," half. */
const DIGIT_EM = 0.6;
const PUNCTUATION_EM = 0.3;
/** The gap between the "$" and the price, in em of the price. */
const SIGN_GAP_EM = 0.1;
const MIN_PRICE_PT = 8;

export type LabelLayout = {
  namePt: number;
  /** The content line and the price without taxes. */
  detailPt: number;
  /** The digits under the barcode. */
  codePt: number;
  barcodeHeightMm: number;
  pricePt: number;
};

/**
 * Type sizes for one label of `preset` whose price reads `priceText`
 * ("5.900", without the "$"). Everything but the price has a fixed size per
 * label height; the price gets the largest size that fits both the height
 * left over and the label's width, so a six-digit price shrinks instead of
 * being cut off. The content line's height is always reserved, so products
 * with and without a content print the same price size. So do the cells on
 * the edge of the page and the rest: every cell is sized as the one that
 * loses the most room to the printer's margin (see labelSafeInsets).
 */
export function labelLayout(
  preset: SheetPreset,
  priceText: string,
): LabelLayout {
  const insetXMm = Math.max(...columnInsets(preset).map(([a, b]) => a + b));
  const insetYMm = Math.max(...rowInsets(preset).map(([a, b]) => a + b));

  /* The 65-per-sheet cells (21,2 mm tall) need tighter type than the rest. */
  const small = preset.labelHeightMm < 26;
  const namePt = small ? 6 : 8;
  const detailPt = small ? 5 : 6.5;
  const codePt = small ? 4.5 : 5;
  const barcodeHeightMm = small ? 2.5 : preset.labelHeightMm < 32 ? 3.5 : 4.5;

  const fixedMm =
    (namePt + 2 * detailPt + codePt) * TIGHT_LEADING * MM_PER_PT +
    barcodeHeightMm +
    2 * LABEL_PADDING_Y_MM +
    insetYMm;
  const byHeightPt = (preset.labelHeightMm - fixedMm) / MM_PER_PT;

  let widthEm = PRICE_SIGN_SCALE * DIGIT_EM + SIGN_GAP_EM;
  for (const char of priceText) {
    widthEm += /\d/.test(char) ? DIGIT_EM : PUNCTUATION_EM;
  }
  const byWidthPt =
    (preset.labelWidthMm - 2 * LABEL_PADDING_X_MM - insetXMm) /
    widthEm /
    MM_PER_PT;

  /* Half points are plenty; rounding down keeps the fit. */
  const pricePt = Math.max(
    MIN_PRICE_PT,
    Math.floor(Math.min(byHeightPt, byWidthPt) * 2) / 2,
  );
  return { namePt, detailPt, codePt, barcodeHeightMm, pricePt };
}
