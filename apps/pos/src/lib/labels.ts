import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import { isIsoDate, localDayRange, shiftIsoDate } from "./day";

/**
 * A4 adhesive label sheet layout. Label cells are absolute millimetres so the
 * printed grid lands on the stickers — the print dialog must be at 100% scale
 * ("sin ajustar a página").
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

/** Common A4 sticker-sheet formats sold locally (65/40/24 etiquetas). */
export const SHEET_PRESETS: SheetPreset[] = [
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

export const DEFAULT_PRESET_KEY = "a4-65";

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
  weightGrams?: number;
};

/** Whether a label printed from `before` no longer matches `after`. */
export function labelDataChanged(before: LabelData, after: LabelData): boolean {
  return (
    before.name !== after.name ||
    before.unitPriceCents !== after.unitPriceCents ||
    (before.ivaRateId ?? DEFAULT_IVA_RATE_ID) !==
      (after.ivaRateId ?? DEFAULT_IVA_RATE_ID) ||
    before.weightGrams !== after.weightGrams
  );
}

/**
 * Which products the labels page lists, by when their label data last
 * changed. "since-print" is the label queue: what changed after the last
 * time labels were printed, and everything while nothing was printed yet.
 */
export const LABEL_PERIODS = [
  { key: "since-print", label: "Desde la última impresión" },
  { key: "today", label: "Hoy" },
  { key: "7d", label: "Últimos 7 días" },
  { key: "30d", label: "Últimos 30 días" },
  { key: "from", label: "Desde una fecha" },
  { key: "all", label: "Todo el catálogo" },
] as const;

export type LabelPeriodKey = (typeof LABEL_PERIODS)[number]["key"];

export const DEFAULT_PERIOD_KEY: LabelPeriodKey = "since-print";

export function isLabelPeriodKey(value: string): value is LabelPeriodKey {
  return LABEL_PERIODS.some((period) => period.key === value);
}

/**
 * The timestamp a product must have changed at or after to be listed under
 * `period`, or undefined for no cutoff. Day periods start at local midnight
 * ("últimos 7 días" is today plus the six days before it), so the list
 * doesn't shift as the clock runs.
 */
export function periodStart(
  period: LabelPeriodKey,
  context: {
    /** Today as `YYYY-MM-DD`, local. */
    today: string;
    /** When labels were last printed; absent → never. */
    printedAt?: number;
    /** The "from" date as `YYYY-MM-DD`; an invalid one means no cutoff. */
    from?: string;
  },
): number | undefined {
  switch (period) {
    case "since-print":
      return context.printedAt;
    case "today":
      return localDayRange(context.today).from;
    case "7d":
      return localDayRange(shiftIsoDate(context.today, -6)).from;
    case "30d":
      return localDayRange(shiftIsoDate(context.today, -29)).from;
    case "from":
      return context.from !== undefined && isIsoDate(context.from)
        ? localDayRange(context.from).from
        : undefined;
    case "all":
      return undefined;
  }
}
