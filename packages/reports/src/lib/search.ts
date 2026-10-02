/**
 * The URL search params of the Comprobantes and Informes routes, so a
 * reload or a shared link lands on the same day or period. Anything that
 * is not a real `YYYY-MM-DD` day is dropped, which leaves the default.
 */

import { isIsoDate } from "@arca-sdk/core/format";

/** `?date=2026-09-13` on the Comprobantes route; no date means today. */
export function validateDaySearch(search: Record<string, unknown>): {
  date?: string;
} {
  return typeof search.date === "string" && isIsoDate(search.date)
    ? { date: search.date }
    : {};
}

/** `?from=2026-09-01&to=2026-09-30` on the Informes route; no range means the month to date. */
export function validateReportSearch(search: Record<string, unknown>): {
  from?: string;
  to?: string;
} {
  return {
    ...(typeof search.from === "string" && isIsoDate(search.from)
      ? { from: search.from }
      : {}),
    ...(typeof search.to === "string" && isIsoDate(search.to)
      ? { to: search.to }
      : {}),
  };
}
