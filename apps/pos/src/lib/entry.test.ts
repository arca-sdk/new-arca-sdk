import { describe, expect, it } from "vitest";
import { DEFAULT_DEPARTMENTS } from "./departments.ts";
import { parseScanEntry } from "./entry.ts";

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
      text: "a1500",
    });
  });

  it("reads a quantity prefix before a department entry", () => {
    expect(parseScanEntry("3*a1500,50", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "department",
      department: almacen,
      unitPriceCents: 150_050,
      quantity: 3,
      text: "a1500,50",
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
    expect(parseScanEntry("2x a1500", DEFAULT_DEPARTMENTS)).toMatchObject({ kind: "department", quantity: 2, text: "a1500" });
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

  it("keeps a mistyped prefix in the code, so the lookup fails instead of guessing", () => {
    // `x2` for `2x`, then a scan: the field held `x2` and the scanned code
    // is appended, the same text Enter would have submitted.
    expect(parseScanEntry("x27790001234567", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "x27790001234567",
      quantity: 1,
    });
    // The same with the prefix typed right counts for two.
    expect(parseScanEntry("2x7790001234567", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "7790001234567",
      quantity: 2,
    });
  });

  it("reads a minus in front as a removal", () => {
    expect(parseScanEntry("-7790001234567", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "7790001234567",
      quantity: 1,
      remove: true,
    });
    expect(parseScanEntry("- 3*1234", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "1234",
      quantity: 3,
      remove: true,
    });
    expect(parseScanEntry("-2*a1500", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "department",
      department: almacen,
      unitPriceCents: 150_000,
      quantity: 2,
      text: "a1500",
      remove: true,
    });
  });

  it("leaves a minus without anything after it, or inside the code, alone", () => {
    expect(parseScanEntry("-", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "-", quantity: 1 });
    expect(parseScanEntry("AB-12", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "AB-12", quantity: 1 });
  });

  it("reads a slash in front as the whole-ticket discount", () => {
    expect(parseScanEntry("/10", DEFAULT_DEPARTMENTS)).toEqual({ kind: "discount", percent: "10" });
    expect(parseScanEntry("/ 15", DEFAULT_DEPARTMENTS)).toEqual({ kind: "discount", percent: "15" });
  });

  it("reads a bare slash as clearing the discount", () => {
    expect(parseScanEntry("/", DEFAULT_DEPARTMENTS)).toEqual({ kind: "discount", percent: "" });
  });

  it("hands a mistyped discount over as typed, for the field to flag it", () => {
    expect(parseScanEntry("/1o", DEFAULT_DEPARTMENTS)).toEqual({ kind: "discount", percent: "1o" });
    // A scan with a `/` left in the field: the code is not a percent, and
    // the field says so instead of the line landing on the ticket.
    expect(parseScanEntry("/7790001234567", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "discount",
      percent: "7790001234567",
    });
  });

  it("leaves a slash inside a code alone", () => {
    expect(parseScanEntry("AB/12", DEFAULT_DEPARTMENTS)).toEqual({ kind: "code", code: "AB/12", quantity: 1 });
    expect(parseScanEntry("-AB/12", DEFAULT_DEPARTMENTS)).toEqual({
      kind: "code",
      code: "AB/12",
      quantity: 1,
      remove: true,
    });
  });
});
