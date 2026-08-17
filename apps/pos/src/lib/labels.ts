import { DEFAULT_IVA_RATE_ID, divideHalfEven, IVA_RATES } from "@arca-sdk/core/invoice";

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

/** 13 digits whose last digit matches the EAN-13 check digit. */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = code.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === code.charCodeAt(12) - 48;
}

/**
 * Real EAN-13 codes print in their native symbology so store scanners read
 * them as-is; anything else (internal codes, alphanumerics) falls back to
 * Code 128, which encodes any ASCII string.
 */
export function barcodeFormat(code: string): "EAN13" | "CODE128" {
  return isValidEan13(code) ? "EAN13" : "CODE128";
}

/**
 * Price without IVA from the stored final price. Same criterion as the
 * invoice math in @arca-sdk/core: net = gross / (1 + rate), half-even.
 */
export function netPriceCents(
  unitPriceCents: number,
  ivaRateId: number | undefined,
): number {
  const rate = IVA_RATES.find((r) => r.id === (ivaRateId ?? DEFAULT_IVA_RATE_ID));
  const basisPoints = rate?.basisPoints ?? 0;
  return divideHalfEven(unitPriceCents * 10_000, 10_000 + basisPoints);
}

export function chunkIntoPages<T>(items: T[], perPage: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage));
  }
  return pages;
}
