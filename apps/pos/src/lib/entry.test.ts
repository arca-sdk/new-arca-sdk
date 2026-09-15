import { describe, expect, it } from "vitest";
import { DEFAULT_DEPARTMENTS } from "./departments.ts";
import { parseQuantityPrefix, parseScanEntry } from "./entry.ts";

const almacen = DEFAULT_DEPARTMENTS[0]!;

describe("parseScanEntry", () => {
  it("reads a bare code as one unit", () => {
    expect(parseScanEntry("7790001234567", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "7790001234567",
      quantity: 1,
    });
  });

  it("reads a department entry as one unit", () => {
    expect(parseScanEntry("a1500", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "department",
      department: almacen,
      unitPriceCents: 150_000,
      quantity: 1,
    });
  });

  it("reads a quantity prefix before a department entry", () => {
    expect(parseScanEntry("3*a1500,50", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "department",
      department: almacen,
      unitPriceCents: 150_050,
      quantity: 3,
    });
  });

  it("reads a quantity prefix before a code", () => {
    expect(parseScanEntry("12*1234", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "1234",
      quantity: 12,
    });
  });

  it("accepts x as the multiply sign and spaces around it", () => {
    expect(parseScanEntry("2x a1500", DEFAULT_DEPARTMENTS)).toMatchObject({ kind: "department", quantity: 2 });
    expect(parseScanEntry("2 X 1234", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "1234", quantity: 2 });
  });

  it("caps the quantity at four digits and refuses zero", () => {
    expect(parseScanEntry("9999*1234", DEFAULT_DEPARTMENTS)).toMatchObject({ quantity: 9_999 });
    // Not a quantity prefix: the whole text is tried as a code.
    expect(parseScanEntry("10000*1234", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "10000*1234",
      quantity: 1,
    });
    expect(parseScanEntry("0*1234", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "0*1234", quantity: 1 });
  });

  it("leaves a prefix without anything after it in the code", () => {
    expect(parseScanEntry("3*", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "3*", quantity: 1 });
  });

  it("does not take a letter inside an internal code for a multiply sign", () => {
    expect(parseScanEntry("AX12", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "AX12", quantity: 1 });
  });
});

describe("parseQuantityPrefix", () => {
  it("reads a prefix standing alone, with or without spaces", () => {
    expect(parseQuantityPrefix("3*")).toBe(3);
    expect(parseQuantityPrefix(" 12 x ")).toBe(12);
    expect(parseQuantityPrefix("9999×")).toBe(9_999);
  });

  it("is undefined for an empty field", () => {
    expect(parseQuantityPrefix("")).toBeUndefined();
    expect(parseQuantityPrefix("   ")).toBeUndefined();
  });

  it("is undefined for anything that is not a bare prefix", () => {
    // A prefix with something after it is a whole entry, not a count.
    expect(parseQuantityPrefix("3*1234")).toBeUndefined();
    expect(parseQuantityPrefix("0*")).toBeUndefined();
    expect(parseQuantityPrefix("10000*")).toBeUndefined();
    expect(parseQuantityPrefix("3")).toBeUndefined();
    expect(parseQuantityPrefix("*")).toBeUndefined();
    expect(parseQuantityPrefix("a1500")).toBeUndefined();
  });
});
