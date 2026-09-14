import { describe, expect, it } from "vitest";
import { isIsoDate, localDayRange, shiftIsoDate, toIsoDate } from "./day.ts";

describe("isIsoDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isIsoDate("2026-09-13")).toBe(true);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("13/09/2026")).toBe(false);
    expect(isIsoDate("")).toBe(false);
  });
});

describe("localDayRange", () => {
  it("spans local midnight to the next local midnight", () => {
    const { from, to } = localDayRange("2026-09-13");
    expect(new Date(from).toString()).toContain("00:00:00");
    expect(toIsoDate(from)).toBe("2026-09-13");
    expect(toIsoDate(to)).toBe("2026-09-14");
    expect(toIsoDate(to - 1)).toBe("2026-09-13");
  });
});

describe("shiftIsoDate", () => {
  it("crosses month and year boundaries", () => {
    expect(shiftIsoDate("2026-09-30", 1)).toBe("2026-10-01");
    expect(shiftIsoDate("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftIsoDate("2026-09-13", 0)).toBe("2026-09-13");
  });
});
