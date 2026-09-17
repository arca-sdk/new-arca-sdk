/**
 * Calendar-day helpers for the comprobantes history pages. Days are the
 * viewer's local days (the browser's timezone), the same clock the list
 * timestamps are shown in, so "today" matches what the operator sees on the
 * tickets. Browser-only by design: a server has no way to know this timezone.
 */

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isoDateParts(isoDate: string): [number, number, number] {
  return isoDate.split("-").map(Number) as [number, number, number];
}

/** Whether `value` is a `YYYY-MM-DD` date that exists (no 2026-02-30). */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = isoDateParts(value);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/** `YYYY-MM-DD` of a timestamp in the local timezone. */
export function toIsoDate(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local timestamp range `[from, to)` covering one calendar day. */
export function localDayRange(isoDate: string): { from: number; to: number } {
  const [year, month, day] = isoDateParts(isoDate);
  const from = new Date(year, month - 1, day).getTime();
  // Built from the date parts rather than from + 24h, so a DST change
  // inside the day still ends at the next local midnight.
  const to = new Date(year, month - 1, day + 1).getTime();
  return { from, to };
}

/** The `YYYY-MM-DD` `days` after (or, negative, before) `isoDate`. */
export function shiftIsoDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDateParts(isoDate);
  return toIsoDate(new Date(year, month - 1, day + days).getTime());
}
