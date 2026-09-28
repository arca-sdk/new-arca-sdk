import type { AppliedDiscount, ProductDiscount } from "@arca-sdk/core/invoice";

/**
 * What a scan needs to know about a product. Structurally satisfied by the
 * Convex `Doc<"products">` rows the catalog query returns.
 */
export interface ScannedProduct {
  barcode: string;
  /**
   * For a scale label, the catalog barcode the line came from (`barcode` is
   * then the full label); absent when `barcode` is the product itself.
   */
  productBarcode?: string;
  name: string;
  unitPriceCents: number;
  discount?: ProductDiscount;
  /** The promotion `discount` came from, if any (see lib/promotions.ts). */
  promotionId?: string;
  /** Whether a whole-ticket discount reaches this product at all; absent → yes. */
  globalDiscountApplies?: boolean;
  /** Whether it also stacks on the units its promotion discounts; absent → yes. */
  promotionGlobalDiscountApplies?: boolean;
}

export interface CartLine {
  /**
   * The line key: the scanned code for a catalog product, or a synthetic
   * `manual:N` key for an item typed by hand (see {@link addCustomLine}).
   */
  barcode: string;
  /** The catalog barcode behind a scale label (see {@link ScannedProduct}). */
  productBarcode?: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  discount?: ProductDiscount;
  /** Lines of one promotion pool their units for an NxM or pack rule. */
  promotionId?: string;
  globalDiscountApplies?: boolean;
  promotionGlobalDiscountApplies?: boolean;
  /** True for a line typed at the register; it is not in the catalog. */
  custom?: true;
  /** AlicIva Id of a custom line (a product's rate is resolved server-side). */
  ivaRateId?: number;
}

/** What the cashier types for an item that is not in the catalog. */
export interface CustomItem {
  name: string;
  unitPriceCents: number;
  quantity: number;
  /** AlicIva Id; only matters for Factura A/B. */
  ivaRateId?: number;
}

const CUSTOM_KEY_PATTERN = /^manual:(\d+)$/;

/** The custom line an identical entry (name, price and IVA rate) lands on. */
function findCustomLine(
  lines: readonly CartLine[],
  item: CustomItem,
): CartLine | undefined {
  return lines.find(
    (line) =>
      line.custom &&
      line.name === item.name &&
      line.unitPriceCents === item.unitPriceCents &&
      line.ivaRateId === item.ivaRateId,
  );
}

/**
 * Adds an item that is not in the catalog (a price typed by hand). Like a
 * scan, an identical entry — same name, price and IVA rate — does not open
 * a second line: the existing one grows by `quantity` and moves to the end.
 * Otherwise the line gets the next free `manual:N` key, so it never collides
 * with a barcode and stays unique even after other custom lines are removed.
 */
export function addCustomLine(
  lines: readonly CartLine[],
  item: CustomItem,
): CartLine[] {
  const existing = findCustomLine(lines, item);
  if (existing) {
    return [
      ...lines.filter((line) => line !== existing),
      { ...existing, quantity: existing.quantity + item.quantity },
    ];
  }
  const next =
    lines.reduce((max, line) => {
      const match = CUSTOM_KEY_PATTERN.exec(line.barcode);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0) + 1;
  return [
    ...lines,
    {
      barcode: `manual:${next}`,
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      custom: true,
      ivaRateId: item.ivaRateId,
    },
  ];
}

/**
 * Adds a scanned product to the ticket. Scanning a barcode that is already on
 * the ticket must not create a second line: the existing line's quantity goes
 * up by `quantity` (one per scan; more when the cashier typed `3*` before
 * the code) AND the line moves to the end of the list, so the cashier always
 * sees the item they just scanned at the bottom, next to the running total.
 * The scan resolved the promotion as of now, so the merged line takes its
 * discount fields: a rule that changed since the first scan must not linger.
 */
export function addScan(
  lines: readonly CartLine[],
  product: ScannedProduct,
  quantity = 1,
): CartLine[] {
  const existing = lines.find((line) => line.barcode === product.barcode);
  const rest = existing
    ? lines.filter((line) => line.barcode !== product.barcode)
    : [...lines];
  return [
    ...rest,
    existing
      ? {
          ...existing,
          quantity: existing.quantity + quantity,
          discount: product.discount,
          promotionId: product.promotionId,
          globalDiscountApplies: product.globalDiscountApplies,
          promotionGlobalDiscountApplies: product.promotionGlobalDiscountApplies,
        }
      : {
          barcode: product.barcode,
          productBarcode: product.productBarcode,
          name: product.name,
          unitPriceCents: product.unitPriceCents,
          quantity,
          discount: product.discount,
          promotionId: product.promotionId,
          globalDiscountApplies: product.globalDiscountApplies,
          promotionGlobalDiscountApplies: product.promotionGlobalDiscountApplies,
        },
  ];
}

/**
 * Sets a line's quantity in place (no reordering — the cashier is correcting
 * a count, not scanning). Dropping to zero removes the line.
 */
export function setQuantity(
  lines: readonly CartLine[],
  barcode: string,
  quantity: number,
): CartLine[] {
  if (quantity <= 0) return removeLine(lines, barcode);
  return lines.map((line) =>
    line.barcode === barcode ? { ...line, quantity } : line,
  );
}

/** What a `-` entry took off the ticket. */
export interface Removal {
  lines: CartLine[];
  /** The line as it was before the removal. */
  line: CartLine;
  /** Units taken off: what was asked for, or all the line had. */
  removed: number;
}

/**
 * Takes `quantity` units off the line a scan would have added to: the first
 * of `candidates` (the spellings of the scanned code, see lookupCandidates
 * in barcodes.ts) that keys a line. A scale label is keyed by its full code,
 * so the same label finds its own line. The line stays where it is, and goes
 * away when no units are left. Undefined when no line matches.
 */
export function removeScan(
  lines: readonly CartLine[],
  candidates: readonly string[],
  quantity = 1,
): Removal | undefined {
  for (const candidate of candidates) {
    const line = lines.find((l) => !l.custom && l.barcode === candidate);
    if (line) return removeUnits(lines, line, quantity);
  }
  return undefined;
}

/**
 * Takes `quantity` units off the custom line an identical entry would have
 * grown (see {@link addCustomLine}): same name, price and IVA rate.
 * Undefined when there is no such line.
 */
export function removeCustomLine(
  lines: readonly CartLine[],
  item: CustomItem,
): Removal | undefined {
  const line = findCustomLine(lines, item);
  return line && removeUnits(lines, line, item.quantity);
}

/** Takes up to `quantity` units off `line`, in place (see {@link setQuantity}). */
function removeUnits(
  lines: readonly CartLine[],
  line: CartLine,
  quantity: number,
): Removal {
  return {
    lines: setQuantity(lines, line.barcode, line.quantity - quantity),
    line,
    removed: Math.min(quantity, line.quantity),
  };
}

/**
 * Re-applies the current promotions to the catalog lines of a ticket, for
 * when the promotion list loads or changes after a scan: the line keeps the
 * discount it was scanned with otherwise, and the server would price the
 * ticket differently from what the screen shows. `resolve` answers with the
 * discount the catalog product behind a barcode sells with now, or
 * undefined for a code it does not know (a removed product), which leaves
 * the line alone. A scale label resolves through the catalog barcode it
 * came from and, as at scan time (see scannedLine in barcodes.ts), keeps
 * only a percentage discount. Lines whose pricing did not change are kept
 * by reference, and so is the array when nothing changed.
 */
export function repriceLines(
  lines: CartLine[],
  resolve: (barcode: string) => AppliedDiscount | undefined,
): CartLine[] {
  let changed = false;
  const next = lines.map((line) => {
    if (line.custom) return line;
    const resolved = resolve(line.productBarcode ?? line.barcode);
    if (!resolved) return line;
    // A scale label without its promotion keeps only the product's opt-out.
    const applied: AppliedDiscount =
      line.productBarcode === undefined || resolved.discount?.kind === "percent"
        ? resolved
        : resolved.globalDiscountApplies === false
          ? { globalDiscountApplies: false }
          : {};
    if (
      sameDiscount(line.discount, applied.discount) &&
      line.promotionId === applied.promotionId &&
      line.globalDiscountApplies === applied.globalDiscountApplies &&
      line.promotionGlobalDiscountApplies ===
        applied.promotionGlobalDiscountApplies
    ) {
      return line;
    }
    changed = true;
    const {
      discount: _discount,
      promotionId: _promotionId,
      globalDiscountApplies: _global,
      promotionGlobalDiscountApplies: _promotionGlobal,
      ...rest
    } = line;
    return { ...rest, ...applied };
  });
  return changed ? next : lines;
}

function sameDiscount(
  a: ProductDiscount | undefined,
  b: ProductDiscount | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function removeLine(lines: readonly CartLine[], barcode: string): CartLine[] {
  return lines.filter((line) => line.barcode !== barcode);
}
