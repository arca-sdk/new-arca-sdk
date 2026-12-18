import { describe, expect, it } from "vitest";
import { ArcaConfigurationError, normalizeCuit } from "../src";

describe("normalizeCuit", () => {
  it("accepts a valid CUIT as number", () => {
    expect(normalizeCuit(20_123_456_786)).toBe(20_123_456_786);
  });

  it("accepts a valid CUIT string with separators", () => {
    expect(normalizeCuit("20-12345678-6")).toBe(20_123_456_786);
  });

  it("accepts a CUIT with a zero check digit", () => {
    expect(normalizeCuit("20-00000006-0")).toBe(20_000_000_060);
  });

  it("rejects values without exactly 11 digits", () => {
    expect(() => normalizeCuit("123")).toThrow(ArcaConfigurationError);
    expect(() => normalizeCuit(201_234_567_861)).toThrow("11 digits");
  });

  it("rejects CUITs with an invalid mod-11 check digit", () => {
    expect(() => normalizeCuit("20-12345678-5")).toThrow(ArcaConfigurationError);
    expect(() => normalizeCuit(20_123_456_780)).toThrow("check digit");
    expect(() => normalizeCuit("20-00000006-1")).toThrow(ArcaConfigurationError);
  });

  it("rejects non-integer numbers", () => {
    expect(() => normalizeCuit(20_123_456_78.6)).toThrow(ArcaConfigurationError);
  });
});
