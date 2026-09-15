import { parseDepartmentEntry, type Department } from "./departments.ts";

/** The most units one entry can add; the manual form has the same ceiling. */
export const MAX_ENTRY_QUANTITY = 9_999;

/**
 * `3*` in front of what the cashier typed: the register's "×" key. The
 * quantity is a whole number from 1 to {@link MAX_ENTRY_QUANTITY}; `x` is
 * accepted next to `*` for a keyboard without a numpad.
 */
const QUANTITY_PREFIX = String.raw`([1-9]\d{0,3})\s*[*xX×]\s*`;
/** A quantity prefix followed by what it multiplies (`3*1234`). */
const QUANTITY_PATTERN = new RegExp(`^${QUANTITY_PREFIX}(\\S.*)$`);
/** A quantity prefix on its own (`3*`). */
const BARE_QUANTITY_PATTERN = new RegExp(`^${QUANTITY_PREFIX}$`);

/** What Enter in the scan field means. */
export type ScanEntry =
  /** A department key with a price: an item without a code (`a1500`). */
  | {
      kind: "department";
      department: Department;
      unitPriceCents: number;
      quantity: number;
    }
  /** A code for the catalog lookup (a barcode, a PLU, an internal code). */
  | { kind: "code"; code: string; quantity: number };

/**
 * Splits an optional quantity prefix off the text, then reads the rest as a
 * department entry or a code. `3*a1500` is three "Almacen" at $1500;
 * `3*1234` is three of the product coded 1234; `a1500` and `1234` are one
 * of each. Anything that is not a quantity prefix is left in the code, so
 * an internal code never loses characters.
 */
export function parseScanEntry(
  text: string,
  departments: readonly Department[],
): ScanEntry {
  const trimmed = text.trim();
  const prefixed = QUANTITY_PATTERN.exec(trimmed);
  const quantity = prefixed ? Number(prefixed[1]) : 1;
  const rest = prefixed ? prefixed[2]!.trim() : trimmed;
  const entry = parseDepartmentEntry(rest, departments);
  if (entry) return { kind: "department", ...entry, quantity };
  return { kind: "code", code: rest, quantity };
}

/**
 * Reads a quantity prefix standing alone: `3*` with nothing after it. This
 * is what the scan field holds once the cashier types `3*` and then scans:
 * the scanner's characters are taken back out of the field, so the prefix
 * is left by itself and the scan counts for that many. Anything else,
 * including an empty field, is undefined.
 */
export function parseQuantityPrefix(text: string): number | undefined {
  const bare = BARE_QUANTITY_PATTERN.exec(text.trim());
  return bare ? Number(bare[1]) : undefined;
}

/**
 * The quantity a hardware scan carries, given the element it landed in
 * (with the scanned characters already taken out) and the scan field. A
 * bare prefix left in the scan field is the register's × key, so the scan
 * counts for that many and the caller clears the field. A scan that landed
 * anywhere else (the search, the discount) is undefined: what is left there
 * is a query, not a count, even when it happens to read `3*`.
 */
export function scannedQuantity(
  target: unknown,
  scanField: { value: string } | null,
): number | undefined {
  if (scanField === null || target !== scanField) return undefined;
  return parseQuantityPrefix(scanField.value);
}
