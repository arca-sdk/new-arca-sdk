import { describe, expect, it } from "vitest";
import { formatIsoDate } from "@arca-sdk/core/format";
import { parseDateInput } from "./date-input.ts";

describe("day-first date fields", () => {
  it("keeps ambiguous days and months in Argentine order", () => {
    expect(formatIsoDate("2026-04-03")).toBe("03/04/2026");
    expect(parseDateInput("03/04/2026")).toBe("2026-04-03");
    expect(parseDateInput("3/4/2026")).toBe("2026-04-03");
    expect(parseDateInput("03042026")).toBe("2026-04-03");
  });

  it("checks calendar dates without falling back to month-first parsing", () => {
    expect(parseDateInput("29/02/2024")).toBe("2024-02-29");
    expect(parseDateInput("29/02/2026")).toBeUndefined();
    expect(parseDateInput("12/31/2026")).toBeUndefined();
    expect(parseDateInput("31/12/")).toBeUndefined();
  });
});
