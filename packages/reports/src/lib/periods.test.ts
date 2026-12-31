import { describe, expect, it } from "vitest";
import {
  changeLabel,
  defaultReportRange,
  MAX_REPORT_RANGE_DAYS,
  percentChange,
  reportMonthRange,
  reportPresets,
  reportRangeProblem,
  salesOverTime,
} from "./periods.ts";
import { isoDatesBetween, shiftIsoDate } from "@arca-sdk/core/format";

describe("reportMonthRange", () => {
  it.each([
    ["2023-02", "2023-02-28"],
    ["2024-02", "2024-02-29"],
    ["2025-04", "2025-04-30"],
    ["2025-12", "2025-12-31"],
  ])("selects the full calendar month for %s", (month, to) => {
    expect(reportMonthRange(month, "2026-01-10")).toEqual({ from: `${month}-01`, to });
  });

  it("matches the month-to-date default and leaves future months unavailable", () => {
    const today = "2026-03-10";
    expect(reportMonthRange("2026-03", today)).toEqual(defaultReportRange(today));
    expect(reportMonthRange("2026-04", today)).toBeUndefined();
    expect(reportMonthRange("2027-01", today)).toBeUndefined();
  });
});

describe("reportPresets", () => {
  it("offers today, yesterday, rolling windows, the months and the year", () => {
    const presets = Object.fromEntries(
      reportPresets("2026-03-10").map(({ label, from, to }) => [label, `${from}..${to}`]),
    );
    expect(presets).toEqual({
      Hoy: "2026-03-10..2026-03-10",
      Ayer: "2026-03-09..2026-03-09",
      "7 días": "2026-03-04..2026-03-10",
      "30 días": "2026-02-09..2026-03-10",
      "Este mes": "2026-03-01..2026-03-10",
      "Mes anterior": "2026-02-01..2026-02-28",
      "Este año": "2026-01-01..2026-03-10",
    });
  });

  it("defaults to the month to date", () => {
    expect(defaultReportRange("2026-03-10")).toEqual({
      from: "2026-03-01",
      to: "2026-03-10",
    });
  });
});

describe("reportRangeProblem", () => {
  it("accepts a range up to three years", () => {
    expect(reportRangeProblem("2026-03-10", "2026-03-10")).toBeUndefined();
    const last = shiftIsoDate("2024-01-01", MAX_REPORT_RANGE_DAYS - 1);
    expect(reportRangeProblem("2024-01-01", last)).toBeUndefined();
    expect(reportRangeProblem("2024-01-01", shiftIsoDate(last, 1))).toBe("tooLong");
  });

  it("refuses a reversed range", () => {
    expect(reportRangeProblem("2026-03-11", "2026-03-10")).toBe("reversed");
  });
});

describe("salesOverTime", () => {
  it("draws every day of a short range, the ones without sales at zero", () => {
    const bars = salesOverTime(
      [{ day: "2026-03-02", tickets: 3, revenueCents: 4500 }],
      isoDatesBetween("2026-03-01", "2026-03-03"),
    );
    expect(bars.map((bar) => bar.value)).toEqual([0, 4500, 0]);
    expect(bars[1]!.detail).toBe("02/03/2026 · 3 ticket(s)");
  });

  it("groups a long range by month", () => {
    const bars = salesOverTime(
      [
        { day: "2026-01-05", tickets: 1, revenueCents: 100 },
        { day: "2026-01-20", tickets: 2, revenueCents: 200 },
        { day: "2026-04-01", tickets: 1, revenueCents: 50 },
      ],
      isoDatesBetween("2026-01-01", "2026-04-30"),
    );
    expect(bars.map((bar) => bar.value)).toEqual([300, 0, 0, 50]);
    expect(bars[0]!.detail).toContain("3 ticket(s)");
  });
});

describe("changeLabel", () => {
  it("shows the change against the previous period", () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(changeLabel(150, 100)).toBe("▲ 50.0% vs. anterior");
    expect(changeLabel(75, 100)).toBe("▼ 25.0% vs. anterior");
  });

  it("says so when there is nothing to compare with", () => {
    expect(percentChange(150, 0)).toBeUndefined();
    expect(changeLabel(150, 0)).toBe("sin período anterior");
  });
});
