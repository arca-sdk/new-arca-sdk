/**
 * Display and input helpers shared by every app UI and server function: ARS
 * money, the voucher/date strings ARCA uses, and Buenos Aires calendar dates.
 *
 * Browser-safe and Convex-safe by design: this module backs the
 * `@arca-sdk/core/format` subpath export, must never import Node-only
 * modules, and builds its Intl formatters lazily so merely importing it does
 * no work in restricted runtimes.
 */

const BUENOS_AIRES = "America/Argentina/Buenos_Aires";

let arsFormatter: Intl.NumberFormat | undefined;

function ars(): Intl.NumberFormat {
  arsFormatter ??= new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
  });
  return arsFormatter;
}

/** Formats pesos with es-AR conventions: 1234.5 → "$ 1.234,50". */
export function formatArs(pesos: number): string {
  return ars().format(pesos);
}

/** Formats integer ARS cents with es-AR conventions: 123450 → "$ 1.234,50". */
export function formatCents(cents: number): string {
  return ars().format(cents / 100);
}

let gramsFormatter: Intl.NumberFormat | undefined;

/**
 * Formats a net weight for labels and lists: whole grams below 1 kg, kilos
 * with up to three decimals from there on — 500 → "500 g", 1000 → "1 kg",
 * 1250 → "1,25 kg".
 */
export function formatGrams(grams: number): string {
  if (grams < 1000) return `${grams} g`;
  gramsFormatter ??= new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 3,
  });
  return `${gramsFormatter.format(grams / 1000)} kg`;
}

/**
 * The largest amount the apps accept, in integer cents: $9.999.999.999,99.
 * Server validators and price inputs share it so the form never enables a
 * submit the server is going to refuse.
 */
export const MAX_AMOUNT_CENTS = 999_999_999_999;

/**
 * With a decimal comma, the integer part is either plain digits or properly
 * formed three-digit dot groups ("1.234.567,89"); anything else ("12.34,56",
 * "1..234,56") is a typo that must not be read as a different valid price.
 */
const GROUPED_ARS_PATTERN = /^(?:\d+|\d{1,3}(?:\.\d{3})+)?,\d{0,2}$/;

/**
 * Parses a user-typed price into integer cents, or `undefined` when it is not
 * a positive amount with at most two decimals. With a comma the dots are
 * es-AR thousands separators ("1.234,56") and must form valid groups; without
 * one a dot is the decimal point ("1234.56"). A dot-only "1.234" is ambiguous
 * and rejected rather than guessed.
 */
export function parsePriceToCents(input: string): number | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return undefined;
  if (trimmed.includes(",") && !GROUPED_ARS_PATTERN.test(trimmed)) {
    return undefined;
  }
  const normalized = trimmed.includes(",")
    ? trimmed.replaceAll(".", "").replace(",", ".")
    : trimmed;
  if (!/^\d*(?:\.\d{0,2})?$/.test(normalized)) return undefined;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value * 100);
}

/** The edit-field text for a stored price: 185050 → "1850,50". */
export function centsToPriceInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** Formats a CUIT as "20-12345678-9", the way it is printed on tickets. */
export function formatCuit(cuit: number): string {
  const digits = String(cuit).padStart(11, "0");
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
}

/** Formats a voucher as "0001-00000042". */
export function formatVoucher(pointOfSale: number, voucherNumber: number): string {
  return `${String(pointOfSale).padStart(4, "0")}-${String(voucherNumber).padStart(8, "0")}`;
}

/** Formats a yyyymmdd string as dd/mm/yyyy; anything else comes back as is. */
export function formatYyyymmdd(value: string): string {
  if (!/^\d{8}$/.test(value)) return value;
  return `${value.slice(6, 8)}/${value.slice(4, 6)}/${value.slice(0, 4)}`;
}

let isoDateFormatter: Intl.DateTimeFormat | undefined;

/** "2026-08-15" (RFC 3339 full-date) in the Buenos Aires timezone. */
export function isoDateInBuenosAires(timestamp: number): string {
  isoDateFormatter ??= new Intl.DateTimeFormat("en-CA", {
    timeZone: BUENOS_AIRES,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return isoDateFormatter.format(new Date(timestamp));
}

/** "20260815" in Buenos Aires — the CbteFch / FchServ* format WSFE expects. */
export function yyyymmddInBuenosAires(timestamp: number): string {
  return isoDateInBuenosAires(timestamp).replaceAll("-", "");
}

/** Today as yyyymmdd in Buenos Aires, for the CbteFch of a voucher emitted now. */
export function todayInBuenosAires(): string {
  return yyyymmddInBuenosAires(Date.now());
}

let timestampFormatter: Intl.DateTimeFormat | undefined;
let timeFormatter: Intl.DateTimeFormat | undefined;

/** "10:20" — the time of day (viewer's timezone), for lists of one day. */
export function formatTime(timestamp: number): string {
  timeFormatter ??= new Intl.DateTimeFormat("es-AR", { timeStyle: "short" });
  return timeFormatter.format(new Date(timestamp));
}

/** "15/8/26 10:20" — short es-AR date and time (viewer's timezone) for list rows. */
export function formatTimestamp(timestamp: number): string {
  timestampFormatter ??= new Intl.DateTimeFormat("es-AR", {
    dateStyle: "short",
    timeStyle: "short",
  });
  return timestampFormatter.format(new Date(timestamp));
}
