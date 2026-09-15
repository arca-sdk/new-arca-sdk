import { parsePriceToCents } from "@arca-sdk/core/format";

/**
 * A department key, as on a classic register: one letter that stands for a
 * loose description ("Almacen") so an item without a code goes in as
 * letter + price + Enter in the scan field, e.g. `a1500`. The letter is
 * the whole gesture; F2 opens the full form when the item needs a real
 * name, a count or another IVA rate.
 */
export interface Department {
  /** The lowercase letter typed before the price. */
  key: string;
  /** The description the line gets. */
  name: string;
  /** AlicIva Id when it differs from the default rate. */
  ivaRateId?: number;
}

/**
 * The departments the register knows. Letters are per shop in spirit, but a
 * short fixed list serves until they are configured in settings.
 */
export const DEPARTMENTS: readonly Department[] = [
  { key: "a", name: "Almacen" },
  { key: "f", name: "Frutos secos" },
];

/** A department entry parsed from the scan field. */
export interface DepartmentEntry {
  department: Department;
  unitPriceCents: number;
}

const ENTRY_PATTERN = /^([a-z])([\d.,]+)$/i;

/**
 * Reads `a1500` (or `a1500,50`) as an entry for the department behind `a`.
 * Undefined when the text is not a known letter followed by a valid price,
 * so anything else still reaches the barcode lookup untouched: an
 * internal code with letters is longer than one letter, and an unknown
 * letter is not a department.
 */
export function parseDepartmentEntry(
  text: string,
  departments: readonly Department[] = DEPARTMENTS,
): DepartmentEntry | undefined {
  const match = ENTRY_PATTERN.exec(text.trim());
  if (!match) return undefined;
  const key = match[1]!.toLowerCase();
  const department = departments.find((candidate) => candidate.key === key);
  if (!department) return undefined;
  const unitPriceCents = parsePriceToCents(match[2]!);
  if (unitPriceCents === undefined) return undefined;
  return { department, unitPriceCents };
}
