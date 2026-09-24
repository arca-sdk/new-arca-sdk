import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEPARTMENTS,
  parseDepartmentEntry,
  validateDepartment,
  validateDepartments,
  type Department,
} from "./departments.ts";

const almacen = DEFAULT_DEPARTMENTS[0]!;
const frutos = DEFAULT_DEPARTMENTS[1]!;

describe("parseDepartmentEntry", () => {
  it("reads a letter followed by a whole price", () => {
    expect(parseDepartmentEntry("a1500", DEFAULT_DEPARTMENTS)).toEqual({
      department: almacen,
      unitPriceCents: 150_000,
    });
  });

  it("reads a price with a decimal comma", () => {
    expect(parseDepartmentEntry("f1500,50", DEFAULT_DEPARTMENTS)).toEqual({
      department: frutos,
      unitPriceCents: 150_050,
    });
  });

  it("reads a price with a decimal dot and es-AR thousands groups", () => {
    expect(
      parseDepartmentEntry("a1500.50", DEFAULT_DEPARTMENTS)?.unitPriceCents,
    ).toBe(150_050);
    expect(
      parseDepartmentEntry("a1.500,50", DEFAULT_DEPARTMENTS)?.unitPriceCents,
    ).toBe(150_050);
  });

  it("ignores case and surrounding spaces", () => {
    expect(parseDepartmentEntry(" A1500 ", DEFAULT_DEPARTMENTS)?.department).toBe(
      almacen,
    );
  });

  it("leaves an all-digit code (a barcode or PLU) alone", () => {
    expect(parseDepartmentEntry("1500", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(
      parseDepartmentEntry("7790001234567", DEFAULT_DEPARTMENTS),
    ).toBeUndefined();
  });

  it("leaves an unknown key alone", () => {
    expect(parseDepartmentEntry("z1500", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(parseDepartmentEntry("ab1500", DEFAULT_DEPARTMENTS)).toBeUndefined();
  });

  it("leaves anything that is not letters then a price alone", () => {
    expect(parseDepartmentEntry("a1500x", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(parseDepartmentEntry("a-1500", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(parseDepartmentEntry("a 1500", DEFAULT_DEPARTMENTS)).toBeUndefined();
  });

  it("rejects a bad price instead of guessing", () => {
    expect(parseDepartmentEntry("a", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(parseDepartmentEntry("a0", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(parseDepartmentEntry("a1500,505", DEFAULT_DEPARTMENTS)).toBeUndefined();
    expect(parseDepartmentEntry("a1.500", DEFAULT_DEPARTMENTS)).toBeUndefined();
  });

  it("answers with the departments it is given", () => {
    const shop: Department[] = [{ key: "p", name: "Panadería", ivaRateId: 4 }];
    expect(parseDepartmentEntry("p800", shop)).toEqual({
      department: shop[0],
      unitPriceCents: 80_000,
    });
    expect(parseDepartmentEntry("a800", shop)).toBeUndefined();
  });

  it("reads a key of more than one letter", () => {
    const shop: Department[] = [
      { key: "f", name: "Fiambres" },
      { key: "fs", name: "Frutos secos" },
      { key: "ver", name: "Verdulería" },
    ];
    expect(parseDepartmentEntry("fs1500", shop)?.department).toBe(shop[1]);
    expect(parseDepartmentEntry("FS1500", shop)?.department).toBe(shop[1]);
    expect(parseDepartmentEntry("f1500", shop)?.department).toBe(shop[0]);
    expect(parseDepartmentEntry("ver1500", shop)?.department).toBe(shop[2]);
    expect(parseDepartmentEntry("fsx1500", shop)).toBeUndefined();
  });

  it("finds nothing when there are no departments", () => {
    expect(parseDepartmentEntry("a1500", [])).toBeUndefined();
  });
});

describe("validateDepartment", () => {
  it("accepts a plain key and name", () => {
    expect(validateDepartment({ key: "a", name: "Almacen" })).toBeUndefined();
    expect(validateDepartment({ key: "abc", name: "Almacen" })).toBeUndefined();
    expect(
      validateDepartment({ key: "p", name: "Panadería", ivaRateId: 4 }),
    ).toBeUndefined();
  });

  it("wants a key of letters only", () => {
    expect(validateDepartment({ key: "", name: "Almacen" })).toMatch(/tecla/);
    expect(validateDepartment({ key: "1", name: "Almacen" })).toMatch(/letras/);
    expect(validateDepartment({ key: "ñ", name: "Almacen" })).toMatch(/letras/);
    expect(validateDepartment({ key: "a b", name: "Almacen" })).toMatch(/letras/);
  });

  it("caps the key length", () => {
    expect(validateDepartment({ key: "abcd", name: "Almacen" })).toMatch(
      /máximo 3/,
    );
  });

  it("wants a description", () => {
    expect(validateDepartment({ key: "a", name: "  " })).toMatch(/descripción/);
    expect(validateDepartment({ key: "a", name: "x".repeat(61) })).toMatch(
      /máximo 60/,
    );
  });

  it("rejects an unknown IVA rate", () => {
    expect(validateDepartment({ key: "a", name: "Almacen", ivaRateId: 99 })).toMatch(
      /alícuota/,
    );
  });
});

describe("validateDepartments", () => {
  it("accepts distinct valid rows", () => {
    expect(
      validateDepartments([
        { key: "a", name: "Almacen" },
        { key: "ab", name: "Bebidas" },
      ]),
    ).toBeUndefined();
    expect(validateDepartments([])).toBeUndefined();
  });

  it("reports a repeated key", () => {
    expect(
      validateDepartments([
        { key: "a", name: "Almacen" },
        { key: "a", name: "Bebidas" },
      ]),
    ).toMatch(/repetida/);
  });

  it("reports the first bad row with its key", () => {
    expect(
      validateDepartments([
        { key: "a", name: "Almacen" },
        { key: "b", name: "" },
      ]),
    ).toMatch(/^b: /);
  });
});
