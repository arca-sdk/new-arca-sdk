import { parsePriceToCents } from "@arca-sdk/core/format";
import { isValidIvaRateId } from "@arca-sdk/core/invoice";

/**
 * A department key, as on a classic register: a short letter key that
 * stands for a loose description ("Almacen") so an item without a code
 * goes in as key + price + Enter in the scan field, e.g. `a1500`. The key is
 * the whole gesture; F2 opens the full form when the item needs a real
 * name, a count or another IVA rate.
 */
export interface Department {
  /** The lowercase letters typed before the price (1 to MAX_DEPARTMENT_KEY_LENGTH). */
  key: string;
  /** The description the line gets. */
  name: string;
  /** AlicIva Id when it differs from the default rate. */
  ivaRateId?: number;
}

/** The longest key allowed: it has to stay a key, not a code. */
export const MAX_DEPARTMENT_KEY_LENGTH = 3;

/** The longest description allowed on a ticket line. */
export const MAX_DEPARTMENT_NAME_LENGTH = 60;

/**
 * The departments a register starts with, until the shop configures its own
 * in settings (Configuración → Teclas de departamento).
 */
export const DEFAULT_DEPARTMENTS: readonly Department[] = [
  { key: "a", name: "Almacen" },
  { key: "f", name: "Frutos secos" },
];

/** A department entry parsed from the scan field. */
export interface DepartmentEntry {
  department: Department;
  unitPriceCents: number;
}

const KEY_PATTERN = /^[a-z]+$/;
const ENTRY_PATTERN = /^([a-z]+)([\d.,]+)$/i;

/** Lowercases and trims a key as typed in settings. */
export function normalizeDepartmentKey(key: string): string {
  return key.trim().toLowerCase();
}

/**
 * Reads `a1500` (or `a1500,50`, or `fs1500` for a two-letter key) as an
 * entry for the department behind the letters. Undefined when the text is
 * not a configured key followed by a valid price, so anything else still
 * reaches the barcode lookup untouched: a barcode is all digits, and
 * letters that are not a key belong to an internal code.
 */
export function parseDepartmentEntry(
  text: string,
  departments: readonly Department[],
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

/**
 * Why one department cannot be saved, or undefined when it can. Expects the
 * key already normalized (see normalizeDepartmentKey). Shared by the
 * settings form (to show the problem next to the row) and the Convex
 * mutation (so the register never loads a key it cannot parse).
 */
export function validateDepartment(department: Department): string | undefined {
  const { key, name, ivaRateId } = department;
  if (key === "") return "Falta la tecla.";
  if (!KEY_PATTERN.test(key)) {
    return "La tecla lleva solo letras de la a a la z, sin acentos ni ñ.";
  }
  if (key.length > MAX_DEPARTMENT_KEY_LENGTH) {
    return `La tecla tiene como máximo ${MAX_DEPARTMENT_KEY_LENGTH} letras.`;
  }
  if (name.trim() === "") return "Falta la descripción.";
  if (name.trim().length > MAX_DEPARTMENT_NAME_LENGTH) {
    return `La descripción tiene como máximo ${MAX_DEPARTMENT_NAME_LENGTH} caracteres.`;
  }
  if (ivaRateId !== undefined && !isValidIvaRateId(ivaRateId)) {
    return "La alícuota de IVA no es válida.";
  }
  return undefined;
}

/**
 * Why a whole list cannot be saved (a repeated key, on top of each row's
 * own problem), or undefined when it can. Keys are compared normalized.
 */
export function validateDepartments(
  departments: readonly Department[],
): string | undefined {
  for (const department of departments) {
    const problem = validateDepartment(department);
    if (problem) return `${department.key || "(sin tecla)"}: ${problem}`;
  }
  const seen = new Set<string>();
  for (const { key } of departments) {
    if (seen.has(key)) return `La tecla ${key} está repetida.`;
    seen.add(key);
  }
  return undefined;
}
