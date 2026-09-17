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
    /* 3 × 11 = 33 labels with no gap, so the cut guides form one grid and
       each cut frees two labels at once. The 66 mm cells fit a full-size
       EAN-13 with room to spare. */
    key: "a4-plain-33",
    name: "Papel común, 33 por hoja (66 × 26 mm)",
    cols: 3,
    rows: 11,
    labelWidthMm: 66,
    labelHeightMm: 26,
    marginXMm: 6,
    marginYMm: 5.5,
    gapXMm: 0,
    gapYMm: 0,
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

export const DEFAULT_PRESET_KEY = "a4-plain-33";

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
