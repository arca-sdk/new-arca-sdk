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

/**
 * `-` in front of an entry: the register's VOID key. The entry names the
 * line the way it was added, and its units come off the ticket instead of
 * going on it.
 */
const REMOVE_PATTERN = /^-\s*(\S.*)$/;

/**
 * `/` in front of a number: the whole-ticket discount, as a percent
 * (`/10`). The numpad's ÷ key is the one sign every keyboard has next to
 * the digits, so the discount is typed without leaving the scan field. A
 * `/` on its own takes the discount off.
 */
const DISCOUNT_PATTERN = /^\/\s*(.*)$/;

/**
 * What Enter in the scan field means. `remove` is set when the entry takes
 * units off the ticket (`-1234`) instead of adding them.
 */
export type ScanEntry =
  /** A department key with a price: an item without a code (`a1500`). */
  | {
      kind: "department";
      department: Department;
      unitPriceCents: number;
      quantity: number;
      /** The key and price as typed, without the quantity (`a1500`). */
      text: string;
      remove?: true;
    }
  /** A code for the catalog lookup (a barcode, a PLU, an internal code). */
  | { kind: "code"; code: string; quantity: number; remove?: true }
  /**
   * The whole-ticket discount, as typed after the `/` (`"10"` for `/10`,
   * `""` for a bare `/`, which clears it). The percent is not validated
   * here: the discount field shows the text and its own error, so a typo
   * (`/1o`) is seen and corrected instead of silently ignored.
   */
  | { kind: "discount"; percent: string };

/**
 * Splits an optional quantity prefix off the text, then reads the rest as a
 * department entry or a code. `3*a1500` is three "Almacen" at $1500;
 * `3*1234` is three of the product coded 1234; `a1500` and `1234` are one
 * of each. Anything that is not a quantity prefix is left in the code, so
 * an internal code never loses characters. A `-` in front of all that
 * (`-1234`, `-3*1234`, `-a1500`) removes instead of adding; a `-` with
 * nothing after it stays in the code. A `/` in front (`/10`) is the
 * whole-ticket discount instead of a line, and a bare `/` clears it.
 *
 * This is the one reading of an entry: a code typed and entered, and a
 * hardware scan with whatever was typed before it, both come through here,
 * so the two cannot behave differently.
 */
export function parseScanEntry(
  text: string,
  departments: readonly Department[],
): ScanEntry {
  const discount = DISCOUNT_PATTERN.exec(text.trim());
  if (discount) return { kind: "discount", percent: discount[1]!.trim() };
  const removal = REMOVE_PATTERN.exec(text.trim());
  const trimmed = removal ? removal[1]!.trim() : text.trim();
  const remove = removal ? { remove: true as const } : {};
  const prefixed = QUANTITY_PATTERN.exec(trimmed);
  const quantity = prefixed ? Number(prefixed[1]) : 1;
  const rest = prefixed ? prefixed[2]!.trim() : trimmed;
  const entry = parseDepartmentEntry(rest, departments);
  if (entry) {
    return { kind: "department", ...entry, quantity, text: rest, ...remove };
  }
  return { kind: "code", code: rest, quantity, ...remove };
}
