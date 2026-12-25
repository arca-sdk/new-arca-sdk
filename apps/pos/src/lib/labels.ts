import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import { formatCentsShort, type NetContent } from "@arca-sdk/core/format";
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
    /* 9 × 4 = 36 labels; the gaps leave room for the scissors between the
       cut guides, and the 45,5 mm cells fit a full-size EAN-13. */
    key: "a4-plain-36",
    name: "Papel común (45,5 × 28 mm)",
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
    name: "Autoadhesiva (38,1 × 21,2 mm)",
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
    name: "Autoadhesiva (52,5 × 29,7 mm)",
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
    name: "Autoadhesiva (70 × 37 mm)",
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

/** The format select's value for a sheet of cells sized by the cashier. */
export const CUSTOM_PRESET_KEY = "custom";

export function presetByKey(key: string): SheetPreset {
  return SHEET_PRESETS.find((p) => p.key === key) ?? SHEET_PRESETS[0];
}

/* -------------------------------------------------------------------------
 * Custom sheets: the cashier types the size of one label and the grid is
 * derived from it (for sticker sheets no preset covers, or paper cut to a
 * size of their own).
 * ------------------------------------------------------------------------- */

/** One label's size, in millimetres. */
export type CustomLabelSize = { widthMm: number; heightMm: number };

/**
 * The sizes a custom label accepts. The floor keeps every line legible:
 * 17 mm is the shortest cell where the small type of labelLayout plus a
 * price at MIN_PRICE_PT still fit, and 25 mm the narrowest where a
 * five-character price does (the barcode shrinks below GS1's floor under
 * ≈ 38 mm, but its digits stay). The ceiling is the printable area of the
 * page: one label per sheet, inside the printer's margin.
 */
export const CUSTOM_LABEL_LIMITS_MM = {
  minWidth: 25,
  maxWidth: A4_WIDTH_MM - 2 * PRINTER_SAFE_MARGIN_MM,
  minHeight: 17,
  maxHeight: A4_HEIGHT_MM - 2 * PRINTER_SAFE_MARGIN_MM,
};

/** A common roll-label size, as the starting point of the custom inputs. */
export const DEFAULT_CUSTOM_SIZE: CustomLabelSize = { widthMm: 50, heightMm: 30 };

/**
 * Reads a millimetre field as typed ("45,5" or "45.5", with or without
 * spaces), to a tenth of a millimetre, which is as fine as a sticker sheet
 * is cut; undefined when it's empty or not a number.
 */
export function parseMm(raw: string): number | undefined {
  const mm = parseDecimal(raw);
  return mm === undefined ? undefined : roundToTenth(mm);
}

/** Millimetres as the presets' names print them: "45,5", "28". */
export function formatMm(mm: number): string {
  return formatTenths(mm);
}

/** Rows first, then columns, for both preset and custom sheets. */
export function formatSheetGrid({ rows, cols }: SheetPreset): string {
  const rowCount = `${rows}\u00a0${rows === 1 ? "fila" : "filas"}`;
  const colCount = `${cols}\u00a0${cols === 1 ? "columna" : "columnas"}`;
  return `${rows * cols} por hoja · ${rowCount} × ${colCount}`;
}

/** A positive decimal as typed, with a comma or a point, not rounded. */
function parseDecimal(raw: string): number | undefined {
  const text = raw.trim().replace(",", ".");
  if (text === "" || !/^\d+(\.\d+)?$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

function roundToTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A number to a tenth, with a decimal comma: "45,5", "28". */
function formatTenths(value: number): string {
  return String(roundToTenth(value)).replace(".", ",");
}

/** Why `size` can't be printed, in the cashier's words; undefined when it can. */
export function customSizeProblem(size: CustomLabelSize): string | undefined {
  const { minWidth, maxWidth, minHeight, maxHeight } = CUSTOM_LABEL_LIMITS_MM;
  if (size.widthMm < minWidth || size.widthMm > maxWidth) {
    return `El ancho tiene que estar entre ${minWidth} y ${maxWidth} mm.`;
  }
  if (size.heightMm < minHeight || size.heightMm > maxHeight) {
    return `El alto tiene que estar entre ${minHeight} y ${maxHeight} mm.`;
  }
  return undefined;
}

/** Whether `size` is one the page can print (see customSizeProblem). */
export function isValidCustomSize(size: CustomLabelSize): boolean {
  return customSizeProblem(size) === undefined;
}

/**
 * The A4 sheet for labels of `size`, which must pass customSizeProblem: as
 * many cells as fit the page inside the printer's margin, no gaps between
 * them (the cut guides meet on the cut line, and the padding inside each
 * cell keeps the text off it), and the room left over split into equal
 * margins so the grid is centred. The margins are never under
 * PRINTER_SAFE_MARGIN_MM, so no cell needs labelSafeInsets and every label
 * on the sheet is typeset the same.
 */
export function customSheetPreset(size: CustomLabelSize): SheetPreset {
  const cols = cellsAlong(A4_WIDTH_MM, size.widthMm);
  const rows = cellsAlong(A4_HEIGHT_MM, size.heightMm);
  return {
    key: CUSTOM_PRESET_KEY,
    name: `Personalizado (${formatMm(size.widthMm)} × ${formatMm(size.heightMm)} mm)`,
    cols,
    rows,
    labelWidthMm: size.widthMm,
    labelHeightMm: size.heightMm,
    marginXMm: (A4_WIDTH_MM - cols * size.widthMm) / 2,
    marginYMm: (A4_HEIGHT_MM - rows * size.heightMm) / 2,
    gapXMm: 0,
    gapYMm: 0,
  };
}

/** How many cells of `sizeMm` fit `pageMm` inside the printer's margin, at least one. */
function cellsAlong(pageMm: number, sizeMm: number): number {
  const printable = pageMm - 2 * PRINTER_SAFE_MARGIN_MM;
  /* The epsilon absorbs float noise: three 66,6 mm cells are three, not two. */
  return Math.max(1, Math.floor(printable / sizeMm + 1e-9));
}

/** The sheet the format `key` names: a preset, or the custom one at `custom`. */
export function sheetPresetFor(key: string, custom: CustomLabelSize): SheetPreset {
  return key === CUSTOM_PRESET_KEY ? customSheetPreset(custom) : presetByKey(key);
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
 * the label on the shelf stale, so these are the changes that put a
 * product in the label queue (`products.labelPending`) and order it there
 * (`products.labelChangedAt`); stock, discounts and the rest of the row
 * don't count.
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

/** The picks with one more label of `product`: what scanning its code adds. */
export function addOneCopy<K, T extends { _id: K }>(
  picks: Map<K, LabelPick<T>>,
  product: T,
): Map<K, LabelPick<T>> {
  const count = picks.get(product._id)?.count ?? 0;
  return setPickCount(picks, product, String(count + 1));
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
/* The price's advance widths in em, in Inter Display Black (see
   .label-price in styles.css), rounded up so a price never overflows: from
   0,41 em ("1") to 0,69 em ("4"). */
const PRICE_DIGIT_EM: Record<string, number> = {
  "0": 0.69,
  "1": 0.42,
  "2": 0.64,
  "3": 0.64,
  "4": 0.7,
  "5": 0.63,
  "6": 0.65,
  "7": 0.58,
  "8": 0.65,
  "9": 0.65,
};
/** The "$" in Inter Display Bold, before PRICE_SIGN_SCALE. */
const PRICE_SIGN_EM = 0.66;
/** The gap between the "$" and the price, in em of the price. */
const SIGN_GAP_EM = 0.1;
/** The "." and "," between the digits. */
const PRICE_SEPARATOR_EM = 0.27;
/** The smallest price a label prints, whether sized to fit or by the cashier. */
export const MIN_PRICE_PT = 8;

/**
 * The price size field as typed: a size, undefined for the automatic one
 * (the field left empty), or why it's neither, in the cashier's words.
 */
export type PricePtEntry =
  | { ok: true; pt: number | undefined }
  | { ok: false; problem: string };

/**
 * Reads the price size the cashier typed ("24" or "24,5"), in points, to a
 * tenth like the millimetre fields. There's no ceiling: a size larger than
 * the label holds prints the price as large as it fits, like the automatic
 * size.
 */
export function readPricePt(raw: string): PricePtEntry {
  if (raw.trim() === "") return { ok: true, pt: undefined };
  const pt = parseDecimal(raw);
  if (pt === undefined) {
    return {
      ok: false,
      problem: "Escribí el tamaño en puntos, o dejalo vacío para el automático.",
    };
  }
  /* The minimum holds for what was typed: 7,96 is refused, not rounded up to 8. */
  if (pt < MIN_PRICE_PT) {
    return {
      ok: false,
      problem: `El precio tiene que tener al menos ${MIN_PRICE_PT} pt.`,
    };
  }
  return { ok: true, pt: roundToTenth(pt) };
}

/** A price size as the field shows it: "24,5", "24". */
export function formatPricePt(pt: number): string {
  return formatTenths(pt);
}

/**
 * The price as the label prints it, without the "$" (set apart, smaller):
 * "5.900", or "5900" without the thousands dot, which the cashier can drop
 * so a long price prints larger. A price with cents keeps its comma
 * ("1234,50").
 */
export function labelPriceText(cents: number, thousandsDot: boolean): string {
  const text = formatCentsShort(cents).replace(/^\$\s*/, "");
  return thousandsDot ? text : text.replaceAll(".", "");
}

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
 * `pricePt`, the size the cashier picked (see readPricePt), caps the
 * price instead of letting it fill the cell; a price that doesn't fit at
 * that size still shrinks to fit.
 */
export function labelLayout(
  preset: SheetPreset,
  priceText: string,
  pricePt?: number,
): LabelLayout {
  const { insetXMm, insetYMm } = worstInsets(preset);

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

  let widthEm = PRICE_SIGN_SCALE * PRICE_SIGN_EM + SIGN_GAP_EM;
  for (const char of priceText) {
    widthEm += PRICE_DIGIT_EM[char] ?? PRICE_SEPARATOR_EM;
  }
  const byWidthPt =
    (preset.labelWidthMm - 2 * LABEL_PADDING_X_MM - insetXMm) /
    widthEm /
    MM_PER_PT;

  /* Half points are plenty; rounding down keeps the fit. */
  const fitPt = Math.max(
    MIN_PRICE_PT,
    Math.floor(Math.min(byHeightPt, byWidthPt) * 2) / 2,
  );
  return {
    namePt,
    detailPt,
    codePt,
    barcodeHeightMm,
    pricePt: pricePt === undefined ? fitPt : Math.min(pricePt, fitPt),
  };
}

/** The padding the cell that loses the most to the printer's margin adds, per axis. */
function worstInsets(preset: SheetPreset): { insetXMm: number; insetYMm: number } {
  return {
    insetXMm: Math.max(...columnInsets(preset).map(([a, b]) => a + b)),
    insetYMm: Math.max(...rowInsets(preset).map(([a, b]) => a + b)),
  };
}

/* Advance widths in em of a bold sans-serif, rounded up so a name never
   overflows: a capital is ≈ 0,72 em wide in Arial/Helvetica Bold and a
   digit ≈ 0,56 em; M (0,83) and W (0,94) are wider than the capitals'
   bound, so they get their own. */
const CAPITAL_EM = 0.78;
const DIGIT_EM = 0.6;
const WIDE_CAPITAL_EM: Record<string, number> = { M: 0.9, W: 1 };
const SPACE_EM = 0.3;
/* The smallest type a label prints already (the code digits on the
   65-per-sheet cells): a name too long for the cell even at this size is
   cut at the cell's edge. */
const MIN_NAME_PT = 4.5;

/**
 * A character's advance width in em, as the name-only label sizes it: in
 * capitals, since the label prints the name uppercase.
 */
function charEm(char: string): number {
  if (/\s/.test(char)) return SPACE_EM;
  if (/\d/.test(char)) return DIGIT_EM;
  return WIDE_CAPITAL_EM[char.toUpperCase()] ?? CAPITAL_EM;
}

/** The width of `text` on one line, in em. */
function textEm(text: string): number {
  let em = 0;
  for (const char of text) em += charEm(char);
  return em;
}

/**
 * The lines `text` takes in a column `lineEm` wide: broken at spaces, and
 * between any two characters of a word longer than a line (the label sets
 * the name with `overflow-wrap: anywhere`).
 */
function lineCount(text: string, lineEm: number): number {
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    const width = textEm(word);
    const joined = used === 0 ? width : used + SPACE_EM + width;
    if (joined <= lineEm) {
      used = joined;
    } else if (width <= lineEm) {
      lines++;
      used = width;
    } else {
      // Too long for any line: it starts a line of its own and breaks
      // wherever a line fills up.
      if (used > 0) lines++;
      used = 0;
      for (const char of word) {
        const w = charEm(char);
        if (used > 0 && used + w > lineEm) {
          lines++;
          used = 0;
        }
        used += w;
      }
    }
  }
  return lines;
}

/**
 * The type size of a label that prints nothing but the product's name
 * (an article whose price comes on the scale's own label, see
 * sellsByScaleLabel in barcodes.ts): the largest size, in half points, at
 * which the name wrapped at its spaces fits the cell. A long name wraps
 * onto more lines before it shrinks, but a word is never split to grow
 * larger: only one too long for a line at the smallest size breaks. Like
 * labelLayout, every cell is sized as the one that loses the most room to
 * the printer's margin.
 */
export function nameOnlyLabelPt(preset: SheetPreset, name: string): number {
  const { insetXMm, insetYMm } = worstInsets(preset);
  const widthMm = preset.labelWidthMm - 2 * LABEL_PADDING_X_MM - insetXMm;
  const heightMm = preset.labelHeightMm - 2 * LABEL_PADDING_Y_MM - insetYMm;
  const fits = (pt: number) =>
    lineCount(name, widthMm / (pt * MM_PER_PT)) *
      pt *
      TIGHT_LEADING *
      MM_PER_PT <=
    heightMm;
  const longestWordEm = Math.max(
    0,
    ...name.split(/\s+/).map((word) => textEm(word)),
  );
  /* A larger size never takes fewer lines, so the fit is monotonic:
     search the half points between the floor and the smaller of one line
     filling the height and the longest word filling the width. */
  let low = 2 * MIN_NAME_PT;
  let high = Math.floor(
    Math.min(
      (2 * heightMm) / (TIGHT_LEADING * MM_PER_PT),
      longestWordEm === 0
        ? Infinity
        : (2 * widthMm) / (longestWordEm * MM_PER_PT),
    ),
  );
  if (high <= low || !fits(low / 2)) return MIN_NAME_PT;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid / 2)) low = mid;
    else high = mid - 1;
  }
  return low / 2;
}
