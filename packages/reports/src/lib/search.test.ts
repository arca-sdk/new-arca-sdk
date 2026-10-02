import { describe, expect, it } from "vitest";
import { validateDaySearch, validateReportSearch } from "./search.ts";

describe("validateDaySearch", () => {
  it("keeps a real day and drops anything else", () => {
    expect(validateDaySearch({ date: "2026-09-13" })).toEqual({ date: "2026-09-13" });
    expect(validateDaySearch({ date: "2026-02-30" })).toEqual({});
    expect(validateDaySearch({ date: 20260913 })).toEqual({});
    expect(validateDaySearch({})).toEqual({});
  });
});

describe("validateReportSearch", () => {
  it("keeps each end of the range on its own", () => {
    expect(validateReportSearch({ from: "2026-09-01", to: "2026-09-30" })).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(validateReportSearch({ from: "2026-09-01", to: "ayer" })).toEqual({
      from: "2026-09-01",
    });
    expect(validateReportSearch({})).toEqual({});
  });
});
