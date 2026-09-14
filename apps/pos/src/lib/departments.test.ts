import { describe, expect, it } from "vitest";
import { DEPARTMENTS, parseDepartmentEntry, type Department } from "./departments.ts";

const almacen = DEPARTMENTS[0]!;
const frutos = DEPARTMENTS[1]!;

describe("parseDepartmentEntry", () => {
  it("reads a letter followed by a whole price", () => {
    expect(parseDepartmentEntry("a1500")).toEqual({
      department: almacen,
      unitPriceCents: 150_000,
    });
  });

  it("reads a price with a decimal comma", () => {
    expect(parseDepartmentEntry("f1500,50")).toEqual({
      department: frutos,
      unitPriceCents: 150_050,
    });
  });

  it("reads a price with a decimal dot and es-AR thousands groups", () => {
    expect(parseDepartmentEntry("a1500.50")?.unitPriceCents).toBe(150_050);
    expect(parseDepartmentEntry("a1.500,50")?.unitPriceCents).toBe(150_050);
  });

  it("ignores case and surrounding spaces", () => {
    expect(parseDepartmentEntry(" A1500 ")?.department).toBe(almacen);
  });

  it("leaves an all-digit code (a barcode or PLU) alone", () => {
    expect(parseDepartmentEntry("1500")).toBeUndefined();
    expect(parseDepartmentEntry("7790001234567")).toBeUndefined();
  });

  it("leaves an unknown letter alone", () => {
    expect(parseDepartmentEntry("z1500")).toBeUndefined();
  });

  it("leaves an internal code with letters alone", () => {
    expect(parseDepartmentEntry("ab1500")).toBeUndefined();
    expect(parseDepartmentEntry("a1500x")).toBeUndefined();
    expect(parseDepartmentEntry("a-1500")).toBeUndefined();
  });

  it("rejects a bad price instead of guessing", () => {
    expect(parseDepartmentEntry("a")).toBeUndefined();
    expect(parseDepartmentEntry("a0")).toBeUndefined();
    expect(parseDepartmentEntry("a1500,505")).toBeUndefined();
    expect(parseDepartmentEntry("a1.500")).toBeUndefined();
  });

  it("answers with the departments it is given", () => {
    const shop: Department[] = [{ key: "p", name: "Panadería", ivaRateId: 4 }];
    expect(parseDepartmentEntry("p800", shop)).toEqual({
      department: shop[0],
      unitPriceCents: 80_000,
    });
    expect(parseDepartmentEntry("a800", shop)).toBeUndefined();
  });
});
