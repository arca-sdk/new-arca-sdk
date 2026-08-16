/** Formats integer ARS cents with es-AR conventions ("$ 1.234,56"). */
export function formatCents(cents: number) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
  }).format(cents / 100);
}

/** Formats a voucher as "0001-00000042". */
export function formatVoucher(pointOfSale: number, voucherNumber: number) {
  return `${String(pointOfSale).padStart(4, "0")}-${String(voucherNumber).padStart(8, "0")}`;
}

/** "14:32" for today's timestamps; the tables page deals in hours, not dates. */
export function formatTime(timestamp: number) {
  return new Intl.DateTimeFormat("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

/** "15/08 14:32" for the history list. */
export function formatDateTime(timestamp: number) {
  return new Intl.DateTimeFormat("es-AR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

/** Parses a user-typed price ("1.234,56" or "1234.56") into integer cents. */
export function parsePriceToCents(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  // With a comma the dots are es-AR thousands separators; without one a dot
  // is the decimal point ("1234.56").
  const normalized = trimmed.includes(",")
    ? trimmed.replace(/\./g, "").replace(",", ".")
    : trimmed;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}
