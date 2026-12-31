/**
 * The periods the Informes page looks at: the presets it offers, the
 * ranges it accepts, the bars of its sales chart and how a period compares
 * with the previous one. Shared by every app with an Informes page.
 */

import type { DailyTotals } from "@arca-sdk/core/analytics";
import {
  formatIsoDate,
  formatIsoDateShort,
  formatMonth,
  formatMonthShort,
  monthDayRange,
  monthOf,
  shiftIsoDate,
} from "@arca-sdk/core/format";

export interface ReportRange {
  from: string;
  to: string;
}

/** A calendar month (YYYY-MM), up to today. Future months have no report yet. */
export function reportMonthRange(
  month: string,
  today: string,
): ReportRange | undefined {
  const { first, last } = monthDayRange(month);
  if (first > today) return undefined;
  return { from: first, to: last < today ? last : today };
}

/** The ranges offered with one click, labelled, for the browser's `today`. */
export function reportPresets(
  today: string,
): (ReportRange & { label: string })[] {
  const thisMonth = monthDayRange(monthOf(today));
  const lastMonth = monthDayRange(monthOf(shiftIsoDate(thisMonth.first, -1)));
  return [
    { label: "Hoy", from: today, to: today },
    { label: "Ayer", from: shiftIsoDate(today, -1), to: shiftIsoDate(today, -1) },
    { label: "7 días", from: shiftIsoDate(today, -6), to: today },
    { label: "30 días", from: shiftIsoDate(today, -29), to: today },
    { label: "Este mes", from: thisMonth.first, to: today },
    { label: "Mes anterior", from: lastMonth.first, to: lastMonth.last },
    { label: "Este año", from: `${today.slice(0, 4)}-01-01`, to: today },
  ];
}

/** The range a report shows without one in the URL: the current month to date. */
export function defaultReportRange(today: string): ReportRange {
  const thisMonth = monthDayRange(monthOf(today));
  return { from: thisMonth.first, to: today };
}

/**
 * Longest range a report accepts, in days: three years, which keeps the
 * day lists bounded and stays under the daily rows the apps' rollup query
 * returns (one per day), so the rollup a report reads is never cut. A
 * wider range in the URL is refused, not silently cut.
 */
export const MAX_REPORT_RANGE_DAYS = 3 * 366;

/**
 * What is wrong with a range, or undefined when a report can be shown.
 * Checked on the strings themselves, before any day list is built: a
 * hand-typed URL may span centuries.
 */
export function reportRangeProblem(
  from: string,
  to: string,
): "reversed" | "tooLong" | undefined {
  if (from > to) return "reversed";
  if (to > shiftIsoDate(from, MAX_REPORT_RANGE_DAYS - 1)) return "tooLong";
  return undefined;
}

/** Past this many days the sales chart groups by month instead of by day. */
export const MONTHLY_CHART_FROM_DAYS = 92;

/** One bar of a chart (the shape of BarDatum in @arca-sdk/ui). */
export interface ChartBar {
  label: string;
  detail: string;
  value: number;
}

/**
 * The daily rows as the sales chart's bars: one per day of `days`, or one
 * per month past MONTHLY_CHART_FROM_DAYS, gaps filled with zeros.
 */
export function salesOverTime(
  rows: readonly Pick<DailyTotals, "day" | "tickets" | "revenueCents">[],
  days: readonly string[],
): ChartBar[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  if (days.length <= MONTHLY_CHART_FROM_DAYS) {
    return days.map((day) => {
      const row = byDay.get(day);
      return {
        label: formatIsoDateShort(day),
        detail: `${formatIsoDate(day)} · ${row?.tickets ?? 0} ticket(s)`,
        value: row?.revenueCents ?? 0,
      };
    });
  }
  const months = new Map<string, { cents: number; tickets: number }>();
  for (const day of days) {
    const month = monthOf(day);
    const row = byDay.get(day);
    const slot = months.get(month) ?? { cents: 0, tickets: 0 };
    slot.cents += row?.revenueCents ?? 0;
    slot.tickets += row?.tickets ?? 0;
    months.set(month, slot);
  }
  return [...months.entries()].map(([month, slot]) => ({
    label: formatMonthShort(month),
    detail: `${formatMonth(month)} · ${slot.tickets} ticket(s)`,
    value: slot.cents,
  }));
}

/** Percent change against the previous period, or undefined when there is nothing to compare. */
export function percentChange(current: number, previous: number): number | undefined {
  if (previous <= 0) return undefined;
  return ((current - previous) / previous) * 100;
}

/** "▲ 12.5% vs. anterior", as a report's tile shows the change. */
export function changeLabel(current: number, previous: number): string {
  const change = percentChange(current, previous);
  return change === undefined
    ? "sin período anterior"
    : `${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}% vs. anterior`;
}
