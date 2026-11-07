/**
 * The URL search params of the Comprobantes and Informes routes, so a
 * reload or a shared link lands on the same day, period or product.
 * Anything that is not a real `YYYY-MM-DD` day is dropped, which leaves
 * the default.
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

/** Longest product filter kept from the URL; a name or a barcode fits well under it. */
const MAX_PRODUCT_SEARCH_LENGTH = 100;

/**
 * `?product=7790895000997` on the point-of-sale Comprobantes and Informes
 * routes: the product a day's tickets are filtered by, or the one a report
 * looks up. The router reads an all-digit value as a number, so a barcode
 * typed into the URL by hand comes back as one; a blank or overlong value
 * is dropped.
 */
export function validateProductSearch(search: Record<string, unknown>): {
  product?: string;
} {
  const raw = search.product;
  const product =
    typeof raw === "string"
      ? raw.trim()
      : typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
        ? String(raw)
        : "";
  return product !== "" && product.length <= MAX_PRODUCT_SEARCH_LENGTH
    ? { product }
    : {};
}
