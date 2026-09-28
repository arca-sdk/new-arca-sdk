import { describe, expect, it } from "vitest";
import {
  addCustomLine,
  addScan,
  removeCustomLine,
  removeLine,
  removeScan,
  repriceLines,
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

  it("re-scanning takes the promotion the scan resolved now", () => {
    const promo = { kind: "nForM", buy: 2, pay: 1 } as const;
    let lines = addScan([], milk);
    lines = addScan(lines, { ...milk, discount: promo, promotionId: "promo-milk" });
    expect(lines).toEqual([
      { ...lines[0], quantity: 2, discount: promo, promotionId: "promo-milk" },
    ]);
    lines = addScan(lines, milk);
    expect(lines[0]).toMatchObject({ quantity: 3 });
    expect(lines[0]!.discount).toBeUndefined();
    expect(lines[0]!.promotionId).toBeUndefined();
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

  it("adds several units at once and merges them into an existing line", () => {
    let lines = addScan([], milk, 3);
    expect(lines[0]).toMatchObject({ barcode: "1234", quantity: 3 });
    lines = addScan(lines, bread);
    lines = addScan(lines, milk, 2);
    expect(lines.map((l) => l.barcode)).toEqual(["5678", "1234"]);
    expect(lines[1]).toMatchObject({ barcode: "1234", quantity: 5 });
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


describe("removeScan", () => {
  it("takes units off the line in place", () => {
    const lines = addScan(addScan([], milk, 3), bread);
    const removal = removeScan(lines, ["1234"], 2);
    expect(removal?.removed).toBe(2);
    expect(removal?.line.quantity).toBe(3);
    expect(removal?.lines.map((l) => [l.barcode, l.quantity])).toEqual([
      ["1234", 1],
      ["5678", 1],
    ]);
  });

  it("drops the line when no units are left, even if asked for more", () => {
    const lines = addScan(addScan([], milk, 2), bread);
    const removal = removeScan(lines, ["1234"], 5);
    expect(removal?.removed).toBe(2);
    expect(removal?.lines.map((l) => l.barcode)).toEqual(["5678"]);
  });

  it("matches the first candidate spelling on the ticket", () => {
    const lines = addScan([], milk);
    expect(removeScan(lines, ["0000000001234", "1234"])?.lines).toEqual([]);
  });

  it("finds a scale label by its full code", () => {
    const label: ScannedProduct = {
      barcode: "2000012015004",
      productBarcode: "2000012",
      name: "Queso · 0,150 kg",
      unitPriceCents: 1500,
    };
    const lines = addScan(addScan([], label), label);
    expect(removeScan(lines, ["2000012015004"])?.lines[0]?.quantity).toBe(1);
    expect(removeScan(lines, ["2000012"])).toBeUndefined();
  });

  it("answers undefined for a code that is not on the ticket, custom lines included", () => {
    const lines = addCustomLine([], { name: "Almacen", unitPriceCents: 1500, quantity: 1 });
    expect(removeScan(lines, ["manual:1"])).toBeUndefined();
    expect(removeScan(addScan([], milk), ["5678"])).toBeUndefined();
  });
});

describe("removeCustomLine", () => {
  it("takes units off the identical custom line", () => {
    const lines = addCustomLine([], { name: "Almacen", unitPriceCents: 1500, quantity: 3 });
    const removal = removeCustomLine(lines, { name: "Almacen", unitPriceCents: 1500, quantity: 1 });
    expect(removal?.removed).toBe(1);
    expect(removal?.lines[0]?.quantity).toBe(2);
  });

  it("answers undefined when the price or the name differs", () => {
    const lines = addCustomLine([], { name: "Almacen", unitPriceCents: 1500, quantity: 1 });
    expect(removeCustomLine(lines, { name: "Almacen", unitPriceCents: 1600, quantity: 1 })).toBeUndefined();
    expect(removeCustomLine(lines, { name: "Frutos secos", unitPriceCents: 1500, quantity: 1 })).toBeUndefined();
  });
});

describe("addCustomLine", () => {
  const bag = { name: "Bolsa", unitPriceCents: 5000, quantity: 1 };

  it("appends a hand-typed item under a synthetic key that is not a barcode", () => {
    const lines = addCustomLine(addScan([], milk), bag);
    expect(lines).toEqual([
      { barcode: "1234", name: "Leche", unitPriceCents: 1850, quantity: 1 },
      {
        barcode: "manual:1",
        name: "Bolsa",
        unitPriceCents: 5000,
        quantity: 1,
        custom: true,
        ivaRateId: undefined,
      },
    ]);
  });

  it("merges an identical entry into the existing line and moves it to the end", () => {
    let lines = addCustomLine([], bag);
    lines = addScan(lines, milk);
    lines = addCustomLine(lines, { ...bag, quantity: 2 });
    expect(lines.map((l) => l.barcode)).toEqual(["1234", "manual:1"]);
    expect(lines[1]).toMatchObject({ name: "Bolsa", quantity: 3 });
  });

  it("keeps entries apart when the price or the IVA rate differ", () => {
    let lines = addCustomLine([], bag);
    lines = addCustomLine(lines, { ...bag, unitPriceCents: 6000 });
    lines = addCustomLine(lines, { ...bag, ivaRateId: 4 });
    expect(lines.map((l) => l.barcode)).toEqual([
      "manual:1",
      "manual:2",
      "manual:3",
    ]);
  });

  it("never reuses the key of a removed custom line", () => {
    let lines = addCustomLine([], bag);
    lines = addCustomLine(lines, { ...bag, name: "Hielo" });
    lines = removeLine(lines, "manual:1");
    lines = addCustomLine(lines, { ...bag, name: "Carbón" });
    expect(lines.map((l) => l.barcode)).toEqual(["manual:2", "manual:3"]);
  });

  it("is edited with the same helpers as a scanned line", () => {
    const lines = setQuantity(addCustomLine([], bag), "manual:1", 4);
    expect(lines[0]).toMatchObject({ custom: true, quantity: 4 });
    expect(removeLine(lines, "manual:1")).toEqual([]);
  });
});

describe("repriceLines", () => {
  const twoForOne = { kind: "nForM", buy: 2, pay: 1 } as const;
  const cookies = addScan([], { barcode: "111", name: "Chocolate", unitPriceCents: 2650 });
  const withPromo = addScan([], {
    barcode: "111",
    name: "Chocolate",
    unitPriceCents: 2650,
    discount: twoForOne,
    promotionId: "promo-cookies",
  });

  it("applies a promotion that arrived after the scan", () => {
    const repriced = repriceLines(cookies, () => ({
      discount: twoForOne,
      promotionId: "promo-cookies",
    }));
    expect(repriced).toEqual(withPromo);
  });

  it("drops a promotion that no longer applies", () => {
    expect(repriceLines(withPromo, () => ({}))).toEqual(cookies);
    expect(
      repriceLines(withPromo, () => ({ globalDiscountApplies: false })),
    ).toEqual([{ ...cookies[0], globalDiscountApplies: false }]);
  });

  it("picks up a change to the promotion's whole-ticket opt-out", () => {
    const repriced = repriceLines(withPromo, () => ({
      discount: twoForOne,
      promotionId: "promo-cookies",
      promotionGlobalDiscountApplies: false,
    }));
    expect(repriced).toEqual([
      { ...withPromo[0], promotionGlobalDiscountApplies: false },
    ]);
  });

  it("keeps lines and the array by reference when nothing changes", () => {
    const same = repriceLines(withPromo, () => ({
      discount: { kind: "nForM", buy: 2, pay: 1 },
      promotionId: "promo-cookies",
    }));
    expect(same).toBe(withPromo);
  });

  it("resolves a scale label through its catalog barcode and keeps only a percentage", () => {
    const label = addScan([], {
      barcode: "2000123004500",
      productBarcode: "111",
      name: "Queso · 0,450 kg",
      unitPriceCents: 4500,
    });
    const seen: string[] = [];
    const tenOff = { kind: "percent", percent: 10 } as const;
    const withPercent = repriceLines(label, (barcode) => {
      seen.push(barcode);
      return { discount: tenOff, promotionId: "promo-cheese" };
    });
    expect(seen).toEqual(["111"]);
    expect(withPercent[0]).toMatchObject({
      barcode: "2000123004500",
      productBarcode: "111",
      discount: tenOff,
      promotionId: "promo-cheese",
    });
    // An NxM has no meaning for a weighed price: the label sells at list.
    // It keeps the product's whole-ticket opt-out, not the promotion's.
    const withPair = repriceLines(withPercent, () => ({
      discount: twoForOne,
      promotionId: "promo-cheese",
      globalDiscountApplies: false,
      promotionGlobalDiscountApplies: false,
    }));
    expect(withPair[0]!.discount).toBeUndefined();
    expect(withPair[0]!.promotionId).toBeUndefined();
    expect(withPair[0]!.globalDiscountApplies).toBe(false);
    expect(withPair[0]!.promotionGlobalDiscountApplies).toBeUndefined();
  });

  it("leaves custom lines and codes the catalog does not know alone", () => {
    const lines = addCustomLine(cookies, { name: "Bolsa", unitPriceCents: 100, quantity: 1 });
    const seen: string[] = [];
    const repriced = repriceLines(lines, (barcode) => {
      seen.push(barcode);
      return undefined;
    });
    expect(repriced).toBe(lines);
    expect(seen).toEqual(["111"]);
  });
});
