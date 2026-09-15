import { describe, expect, it } from "vitest";
import {
  assertValidProductDiscount,
  cartTotals,
  discountedLineTotalCents,
  finalLineTotalCents,
  globalDiscountLineCents,
  isValidDiscountPercent,
  isValidNForM,
  isValidPack,
  isValidProductDiscount,
  type DiscountableLine,
} from "../src/invoice";

describe("isValidDiscountPercent", () => {
  it("accepts integers 1 through 99", () => {
    expect(isValidDiscountPercent(1)).toBe(true);
    expect(isValidDiscountPercent(99)).toBe(true);
  });

  it("rejects 0, 100, fractions and NaN", () => {
    expect(isValidDiscountPercent(0)).toBe(false);
    expect(isValidDiscountPercent(100)).toBe(false);
    expect(isValidDiscountPercent(12.5)).toBe(false);
    expect(isValidDiscountPercent(Number.NaN)).toBe(false);
  });
});

describe("isValidNForM", () => {
  it("accepts promos that charge fewer units than they hand over", () => {
    expect(isValidNForM(2, 1)).toBe(true);
    expect(isValidNForM(3, 2)).toBe(true);
    expect(isValidNForM(3, 1)).toBe(true);
  });

  it("rejects promos that charge the same or more, or non-integers", () => {
    expect(isValidNForM(2, 2)).toBe(false);
    expect(isValidNForM(2, 3)).toBe(false);
    expect(isValidNForM(1, 0)).toBe(false);
    expect(isValidNForM(2, 0)).toBe(false);
    expect(isValidNForM(2.5, 1)).toBe(false);
  });
});

describe("isValidPack", () => {
  it("accepts a pack of 2+ units cheaper than the list price", () => {
    expect(isValidPack(2, 1_600_000, 1_000_000)).toBe(true);
    expect(isValidPack(3, 2_500_000, 1_000_000)).toBe(true);
  });

  it("rejects single-unit packs, non-integers and prices at or above list", () => {
    expect(isValidPack(1, 800_000, 1_000_000)).toBe(false);
    expect(isValidPack(2.5, 1_600_000, 1_000_000)).toBe(false);
    expect(isValidPack(2, 1_600_000.5, 1_000_000)).toBe(false);
    expect(isValidPack(2, 0, 1_000_000)).toBe(false);
    expect(isValidPack(2, 2_000_000, 1_000_000)).toBe(false);
    expect(isValidPack(2, 2_100_000, 1_000_000)).toBe(false);
  });
});

describe("discountedLineTotalCents", () => {
  it("is the list total when the product has no discount", () => {
    expect(discountedLineTotalCents({ unitPriceCents: 1850, quantity: 2 })).toBe(
      3700,
    );
  });

  it("percent: takes the percentage off the line total", () => {
    const line: DiscountableLine = {
      unitPriceCents: 1850,
      quantity: 2,
      discount: { kind: "percent", percent: 20 },
    };
    expect(discountedLineTotalCents(line)).toBe(3700 - 740);
  });

  it("percent: rounds half-even (3% of $1,50 → 4,5 cents off → 4)", () => {
    const line: DiscountableLine = {
      unitPriceCents: 150,
      quantity: 1,
      discount: { kind: "percent", percent: 3 },
    };
    expect(discountedLineTotalCents(line)).toBe(146);
  });

  it("price: charges the sale price per unit ($129 → $99, 3 units)", () => {
    const line: DiscountableLine = {
      unitPriceCents: 12_900,
      quantity: 3,
      discount: { kind: "price", salePriceCents: 9_900 },
    };
    expect(discountedLineTotalCents(line)).toBe(29_700);
  });

  it("2x1: every second unit is free", () => {
    const at = (quantity: number) =>
      discountedLineTotalCents({
        unitPriceCents: 1000,
        quantity,
        discount: { kind: "nForM", buy: 2, pay: 1 },
      });
    expect(at(1)).toBe(1000);
    expect(at(2)).toBe(1000);
    expect(at(3)).toBe(2000);
    expect(at(4)).toBe(2000);
    expect(at(5)).toBe(3000);
  });

  it("3x2: each full group of 3 charges 2; leftovers pay full price", () => {
    const at = (quantity: number) =>
      discountedLineTotalCents({
        unitPriceCents: 1000,
        quantity,
        discount: { kind: "nForM", buy: 3, pay: 2 },
      });
    expect(at(2)).toBe(2000);
    expect(at(3)).toBe(2000);
    expect(at(4)).toBe(3000);
    expect(at(5)).toBe(4000);
    expect(at(6)).toBe(4000);
    expect(at(7)).toBe(5000);
  });

  it("3x1: each full group of 3 charges 1", () => {
    const at = (quantity: number) =>
      discountedLineTotalCents({
        unitPriceCents: 1000,
        quantity,
        discount: { kind: "nForM", buy: 3, pay: 1 },
      });
    expect(at(3)).toBe(1000);
    expect(at(4)).toBe(2000);
    expect(at(6)).toBe(2000);
  });

  it("pack: $10.000 at 2 x $16.000 charges the pair $16.000; leftovers pay list", () => {
    const at = (quantity: number) =>
      discountedLineTotalCents({
        unitPriceCents: 1_000_000,
        quantity,
        discount: { kind: "pack", units: 2, packPriceCents: 1_600_000 },
      });
    expect(at(1)).toBe(1_000_000);
    expect(at(2)).toBe(1_600_000);
    expect(at(3)).toBe(2_600_000);
    expect(at(4)).toBe(3_200_000);
    expect(at(5)).toBe(4_200_000);
  });

  it("pack: a pack price that is not a multiple of its units stays exact", () => {
    const at = (quantity: number) =>
      discountedLineTotalCents({
        unitPriceCents: 40_000,
        quantity,
        discount: { kind: "pack", units: 3, packPriceCents: 100_000 },
      });
    expect(at(3)).toBe(100_000);
    expect(at(6)).toBe(200_000);
    expect(at(7)).toBe(240_000);
  });
});

describe("globalDiscountLineCents", () => {
  const twoForOne: DiscountableLine = {
    unitPriceCents: 1000,
    quantity: 2,
    discount: { kind: "nForM", buy: 2, pay: 1 },
  };

  it("is zero when no global discount is set", () => {
    expect(globalDiscountLineCents(twoForOne, undefined)).toBe(0);
  });

  it("applies on top of the product discount by default", () => {
    // 2x1 leaves 1000; 10% global takes another 100.
    expect(globalDiscountLineCents(twoForOne, 10)).toBe(100);
    expect(finalLineTotalCents(twoForOne, 10)).toBe(900);
  });

  it("is zero for a line that opted out", () => {
    const optedOut: DiscountableLine = {
      ...twoForOne,
      globalDiscountApplies: false,
    };
    expect(globalDiscountLineCents(optedOut, 10)).toBe(0);
    expect(finalLineTotalCents(optedOut, 10)).toBe(1000);
  });
});

describe("cartTotals", () => {
  it("splits list, product discounts and the global discount", () => {
    const lines: DiscountableLine[] = [
      // 2x1 that opted out of the global discount: pays 1000.
      {
        unitPriceCents: 1000,
        quantity: 2,
        discount: { kind: "nForM", buy: 2, pay: 1 },
        globalDiscountApplies: false,
      },
      // 20% off 5000 → 4000; then 10% global → 3600.
      {
        unitPriceCents: 5000,
        quantity: 1,
        discount: { kind: "percent", percent: 20 },
      },
      // No product discount; 10% global on 2000 → 1800.
      { unitPriceCents: 2000, quantity: 1 },
    ];
    expect(cartTotals(lines, 10)).toEqual({
      listCents: 9000,
      productDiscountCents: 2000,
      globalDiscountCents: 600,
      totalCents: 6400,
    });
  });

  it("without a global percent it only applies product discounts", () => {
    const lines: DiscountableLine[] = [
      {
        unitPriceCents: 12_900,
        quantity: 1,
        discount: { kind: "price", salePriceCents: 9_900 },
      },
    ];
    expect(cartTotals(lines)).toEqual({
      listCents: 12_900,
      productDiscountCents: 3_000,
      globalDiscountCents: 0,
      totalCents: 9_900,
    });
  });

  it("is all zeros for an empty cart", () => {
    expect(cartTotals([], 15)).toEqual({
      listCents: 0,
      productDiscountCents: 0,
      globalDiscountCents: 0,
      totalCents: 0,
    });
  });
});

describe("assertValidProductDiscount", () => {
  it("accepts a missing discount and every consistent kind", () => {
    expect(() => assertValidProductDiscount(undefined, 1000)).not.toThrow();
    expect(() =>
      assertValidProductDiscount({ kind: "percent", percent: 20 }, 1000),
    ).not.toThrow();
    expect(() =>
      assertValidProductDiscount({ kind: "price", salePriceCents: 900 }, 1000),
    ).not.toThrow();
    expect(() =>
      assertValidProductDiscount({ kind: "nForM", buy: 3, pay: 2 }, 1000),
    ).not.toThrow();
    expect(() =>
      assertValidProductDiscount(
        { kind: "pack", units: 2, packPriceCents: 1600 },
        1000,
      ),
    ).not.toThrow();
  });

  it("rejects percentages outside 1–99", () => {
    expect(() =>
      assertValidProductDiscount({ kind: "percent", percent: 100 }, 1000),
    ).toThrow(/entre 1 y 99/);
  });

  it("rejects a sale price that is not below the list price", () => {
    expect(() =>
      assertValidProductDiscount({ kind: "price", salePriceCents: 1000 }, 1000),
    ).toThrow(/menor al precio de lista/);
    expect(() =>
      assertValidProductDiscount({ kind: "price", salePriceCents: 0 }, 1000),
    ).toThrow(/mayor a cero/);
  });

  it("rejects an NxM promo that charges as much as it hands over", () => {
    expect(() =>
      assertValidProductDiscount({ kind: "nForM", buy: 2, pay: 2 }, 1000),
    ).toThrow(/NxM/);
  });

  it("rejects a pack of one unit, a zero pack price or a pack at list price", () => {
    expect(() =>
      assertValidProductDiscount(
        { kind: "pack", units: 1, packPriceCents: 800 },
        1000,
      ),
    ).toThrow(/al menos 2 unidades/);
    expect(() =>
      assertValidProductDiscount(
        { kind: "pack", units: 2, packPriceCents: 0 },
        1000,
      ),
    ).toThrow(/mayor a cero/);
    expect(() =>
      assertValidProductDiscount(
        { kind: "pack", units: 2, packPriceCents: 2000 },
        1000,
      ),
    ).toThrow(/menor a las unidades al precio de lista/);
  });
});

describe("isValidProductDiscount", () => {
  it("mirrors assertValidProductDiscount as a boolean", () => {
    expect(isValidProductDiscount(undefined, 1000)).toBe(true);
    expect(
      isValidProductDiscount({ kind: "pack", units: 2, packPriceCents: 1600 }, 1000),
    ).toBe(true);
    expect(
      isValidProductDiscount({ kind: "price", salePriceCents: 900 }, 1000),
    ).toBe(true);
  });

  it("is false once the list price falls under the promo", () => {
    // A 2 x $16 pack stops being a discount when the unit price drops to $7.
    expect(
      isValidProductDiscount({ kind: "pack", units: 2, packPriceCents: 1600 }, 700),
    ).toBe(false);
    expect(
      isValidProductDiscount({ kind: "price", salePriceCents: 900 }, 900),
    ).toBe(false);
  });
});
