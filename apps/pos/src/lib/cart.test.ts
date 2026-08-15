import { describe, expect, it } from "vitest";
import {
  addScan,
  cartTotalCents,
  removeLine,
  setQuantity,
  type CartLine,
  type ScannedProduct,
} from "./cart.ts";

const milk: ScannedProduct = { barcode: "1234", name: "Leche", unitPriceCents: 1850 };
const bread: ScannedProduct = { barcode: "5678", name: "Pan", unitPriceCents: 2990 };

describe("addScan", () => {
  it("appends a new product as a line with quantity 1", () => {
    const lines = addScan([], milk);
    expect(lines).toEqual([
      { barcode: "1234", name: "Leche", unitPriceCents: 1850, quantity: 1 },
    ]);
  });

  it("re-scanning does not duplicate: it bumps the quantity and moves the line to the end", () => {
    // The scenario from the spec: 1234, then 5678, then 1234 again.
    let lines: CartLine[] = [];
    lines = addScan(lines, milk);
    lines = addScan(lines, bread);
    lines = addScan(lines, milk);

    expect(lines.map((l) => l.barcode)).toEqual(["5678", "1234"]);
    expect(lines[1]).toMatchObject({ barcode: "1234", quantity: 2 });
    expect(lines).toHaveLength(2);
  });

  it("carries the product's discount configuration onto the line", () => {
    const offer: ScannedProduct = {
      barcode: "9999",
      name: "Gaseosa",
      unitPriceCents: 4200,
      discount: { kind: "nForM", buy: 2, pay: 1 },
      globalDiscountApplies: false,
    };
    const lines = addScan([], offer);
    expect(lines[0]).toMatchObject({
      discount: { kind: "nForM", buy: 2, pay: 1 },
      globalDiscountApplies: false,
    });
  });

  it("does not mutate the previous cart", () => {
    const before = addScan([], milk);
    const snapshot = structuredClone(before);
    addScan(before, milk);
    expect(before).toEqual(snapshot);
  });
});

describe("setQuantity", () => {
  it("updates the count without reordering", () => {
    const lines = setQuantity(
      [addScan([], milk), addScan([], bread)].flat(),
      "1234",
      5,
    );
    expect(lines.map((l) => l.barcode)).toEqual(["1234", "5678"]);
    expect(lines[0]?.quantity).toBe(5);
  });

  it("removes the line when the quantity drops to zero", () => {
    const lines = setQuantity(addScan([], milk), "1234", 0);
    expect(lines).toEqual([]);
  });
});

describe("removeLine", () => {
  it("drops only the matching barcode", () => {
    const lines = removeLine(addScan(addScan([], milk), bread), "1234");
    expect(lines.map((l) => l.barcode)).toEqual(["5678"]);
  });
});

describe("cartTotalCents", () => {
  it("sums quantity times unit price across lines", () => {
    let lines: CartLine[] = [];
    lines = addScan(lines, milk);
    lines = addScan(lines, bread);
    lines = addScan(lines, milk);
    expect(cartTotalCents(lines)).toBe(1850 * 2 + 2990);
  });

  it("is zero for an empty cart", () => {
    expect(cartTotalCents([])).toBe(0);
  });
});
