import { describe, expect, it } from "vitest";
import {
  applyPromotions,
  assertValidProductDiscount,
  cartTotals,
  computeInvoiceAmounts,
  discountBreakdown,
  discountedLineTotalCents,
  discountedLineTotalsCents,
  finalLineTotalCents,
  finalLineTotalsCents,
  globalDiscountLineCents,
  globalDiscountUnits,
  isValidDiscountPercent,
  isValidNForM,
  isValidPack,
  isValidProductDiscount,
  type DiscountableLine,
  type ProductDiscount,
  type Promotion,
  type RecordedLine,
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

describe("discountedLineTotalsCents", () => {
  /** A line priced by a promotion: the discount plus the promotion's id. */
  type Promo = { discount: ProductDiscount; promotionId: string };
  const cookies2x1: Promo = {
    discount: { kind: "nForM", buy: 2, pay: 1 },
    promotionId: "promo-cookies-2x1",
  };
  const cookiesPack: Promo = {
    discount: { kind: "pack", units: 2, packPriceCents: 1_600_000 },
    promotionId: "promo-cookies-pack",
  };
  const flavour = (
    promo: Promo | ProductDiscount | undefined,
    quantity: number,
    unitPriceCents = 1_000_000,
  ): DiscountableLine => ({
    unitPriceCents,
    quantity,
    ...(promo === undefined
      ? {}
      : "promotionId" in promo
        ? promo
        : { discount: promo }),
  });

  it("prices each line on its own when nothing pools", () => {
    const lines = [
      flavour(undefined, 2),
      flavour({ kind: "percent", percent: 10 }, 1),
      flavour({ kind: "nForM", buy: 2, pay: 1 }, 3),
      flavour({ kind: "pack", units: 2, packPriceCents: 1_600_000 }, 3),
    ];
    expect(discountedLineTotalsCents(lines)).toEqual(
      lines.map((line) => discountedLineTotalCents(line)),
    );
  });

  it("2x1: two flavours of one unit each make a pair; at equal prices the second is free", () => {
    expect(
      discountedLineTotalsCents([flavour(cookies2x1, 1), flavour(cookies2x1, 1)]),
    ).toEqual([1_000_000, 0]);
  });

  it("2x1: units pair up from dearest to cheapest; the cheaper of each pair is free", () => {
    // [10, 10, 8]: the pair is (10, 10) and one $10.000 is free; the $8.000
    // unit is the leftover and pays list.
    expect(
      discountedLineTotalsCents([
        flavour(cookies2x1, 2, 1_000_000),
        flavour(cookies2x1, 1, 800_000),
      ]),
    ).toEqual([1_000_000, 800_000]);
    // [10, 10, 10, 8]: pairs (10, 10) and (10, 8) → one $10.000 and the
    // $8.000 are free.
    expect(
      discountedLineTotalsCents([
        flavour(cookies2x1, 3, 1_000_000),
        flavour(cookies2x1, 1, 800_000),
      ]),
    ).toEqual([2_000_000, 0]);
  });

  it("never charges more than pricing each line on its own", () => {
    const onItsOwn = (lines: DiscountableLine[]) =>
      lines.reduce((sum, line) => sum + discountedLineTotalCents(line), 0);
    const pooledSum = (lines: DiscountableLine[]) =>
      discountedLineTotalsCents(lines).reduce((sum, cents) => sum + cents, 0);
    // A pair on one line plus a cheaper single: the single must not steal
    // the free slot from the pair.
    const pair = [
      flavour(cookies2x1, 2, 1_000_000),
      flavour(cookies2x1, 1, 800_000),
    ];
    expect(pooledSum(pair)).toBe(1_800_000);
    expect(pooledSum(pair)).toBeLessThanOrEqual(onItsOwn(pair));
    // A pack on one line plus a cheaper single: the pack stays whole and
    // the single is the leftover.
    const pack = [
      flavour(cookiesPack, 2, 1_000_000),
      flavour(cookiesPack, 1, 800_000),
    ];
    expect(pooledSum(pack)).toBe(2_400_000);
    expect(pooledSum(pack)).toBeLessThanOrEqual(onItsOwn(pack));
    // And where pooling helps, it does: four singles make two packs.
    const singles = [1, 2, 3, 4].map(() => flavour(cookiesPack, 1));
    expect(pooledSum(singles)).toBe(3_200_000);
    expect(onItsOwn(singles)).toBe(4_000_000);
  });

  it("pack: four flavours of one unit make two packs, three make one", () => {
    expect(
      discountedLineTotalsCents([
        flavour(cookiesPack, 1),
        flavour(cookiesPack, 1),
        flavour(cookiesPack, 1),
        flavour(cookiesPack, 1),
      ]),
    ).toEqual([800_000, 800_000, 800_000, 800_000]);
    // The pack takes the first two (ties keep ticket order), the third
    // pays list.
    expect(
      discountedLineTotalsCents([
        flavour(cookiesPack, 1),
        flavour(cookiesPack, 1),
        flavour(cookiesPack, 1),
      ]),
    ).toEqual([800_000, 800_000, 1_000_000]);
  });

  it("pack: the pack is formed from the dearest units; the cheapest are leftover", () => {
    // $10.000 + $8.000 + $8.000 at 2 x $16.000 → the $10.000 and one $8.000
    // pack (the price split 10:8, in whole cents), the other $8.000 pays
    // list.
    const totals = discountedLineTotalsCents([
      flavour(cookiesPack, 1, 1_000_000),
      flavour(cookiesPack, 2, 800_000),
    ]);
    expect(totals).toEqual([888_888, 1_511_112]);
    expect(totals[0]! + totals[1]!).toBe(2_400_000);
    // Mixed prices inside one pack: split in proportion to list value.
    expect(
      discountedLineTotalsCents([
        flavour(cookiesPack, 1, 1_000_000),
        flavour(cookiesPack, 1, 600_000),
      ]),
    ).toEqual([1_000_000, 600_000]);
  });

  it("pack: a price that does not divide evenly still adds up exactly", () => {
    const threeFor1000: Promo = {
      discount: { kind: "pack", units: 3, packPriceCents: 100_000 },
      promotionId: "promo-alfajores",
    };
    const totals = discountedLineTotalsCents([
      flavour(threeFor1000, 1, 40_000),
      flavour(threeFor1000, 1, 40_000),
      flavour(threeFor1000, 1, 40_000),
    ]);
    expect(totals.reduce((sum, cents) => sum + cents, 0)).toBe(100_000);
    expect(totals).toEqual([33_333, 33_333, 33_334]);
  });

  it("only pools lines priced by the same promotion", () => {
    const other2x1: Promo = {
      discount: { kind: "nForM", buy: 2, pay: 1 },
      promotionId: "promo-snacks-2x1",
    };
    const own2x1: ProductDiscount = { kind: "nForM", buy: 2, pay: 1 };
    expect(
      discountedLineTotalsCents([
        flavour(cookies2x1, 1),
        flavour(other2x1, 1),
        flavour(own2x1, 1),
        flavour(cookiesPack, 1),
      ]),
    ).toEqual([1_000_000, 1_000_000, 1_000_000, 1_000_000]);
  });

  it("does not pool percent or price promotions (they are per unit anyway)", () => {
    const tenOff: Promo = {
      discount: { kind: "percent", percent: 10 },
      promotionId: "promo-10",
    };
    expect(
      discountedLineTotalsCents([flavour(tenOff, 1), flavour(tenOff, 1)]),
    ).toEqual([900_000, 900_000]);
  });

  it("feeds cartTotals, finalLineTotalsCents and the IVA buckets", () => {
    // The second flavour is the free one; the first pays and carries the
    // 10,5% rate, so only its bucket survives.
    const lines = [
      { ...flavour(cookies2x1, 1), ivaRateId: 4 },
      { ...flavour(cookies2x1, 1), ivaRateId: 5 },
    ];
    expect(cartTotals(lines)).toEqual({
      listCents: 2_000_000,
      productDiscountCents: 1_000_000,
      globalDiscountCents: 0,
      totalCents: 1_000_000,
    });
    // The 10% global discount comes off the pooled line total.
    expect(finalLineTotalsCents(lines, 10)).toEqual([900_000, 0]);
    expect(cartTotals(lines, 10).totalCents).toBe(900_000);
    const amounts = computeInvoiceAmounts(lines, 10);
    expect(amounts.totalCents).toBe(900_000);
    expect(amounts.buckets.map((b) => b.id)).toEqual([4]);
    // A line that opted out of the global discount keeps its pooled total.
    const optedOut = [{ ...lines[0]!, globalDiscountApplies: false }, lines[1]!];
    expect(finalLineTotalsCents(optedOut, 10)).toEqual([1_000_000, 0]);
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

describe("a promotion that does not stack with the global discount", () => {
  // $10.000 a unit at 2 x $18.000, the promotion opted out of the global
  // discount; the ticket takes 10% off for paying cash.
  const pack: DiscountableLine = {
    unitPriceCents: 1_000_000,
    quantity: 1,
    discount: { kind: "pack", units: 2, packPriceCents: 1_800_000 },
    promotionId: "promo-pack",
    promotionGlobalDiscountApplies: false,
  };
  const units = (line: DiscountableLine, quantity: number) => ({
    ...line,
    quantity,
  });

  it("leaves a unit the promotion did not discount to the global discount", () => {
    expect(globalDiscountLineCents(pack, 10)).toBe(100_000);
    expect(finalLineTotalCents(pack, 10)).toBe(900_000);
  });

  it("keeps it off the units the promotion discounted", () => {
    expect(globalDiscountLineCents(units(pack, 2), 10)).toBe(0);
    expect(finalLineTotalCents(units(pack, 2), 10)).toBe(1_800_000);
    // The third unit pays list, so it takes the 10%: 18.000 + 9.000.
    expect(globalDiscountLineCents(units(pack, 3), 10)).toBe(100_000);
    expect(finalLineTotalCents(units(pack, 3), 10)).toBe(2_700_000);
  });

  it("does the same for the leftover of an NxM run", () => {
    const threeForTwo: DiscountableLine = {
      unitPriceCents: 100_000,
      quantity: 5,
      discount: { kind: "nForM", buy: 3, pay: 2 },
      promotionId: "promo-3x2",
      promotionGlobalDiscountApplies: false,
    };
    // One run of 3 charges 2 units; the other 2 pay list and take the 10%.
    expect(globalDiscountLineCents(threeForTwo, 10)).toBe(20_000);
    expect(finalLineTotalCents(threeForTwo, 10)).toBe(380_000);
  });

  it("keeps it off every unit of a percentage or a sale price", () => {
    const tenOff: DiscountableLine = {
      unitPriceCents: 1_000_000,
      quantity: 3,
      discount: { kind: "percent", percent: 10 },
      promotionId: "promo-10",
      promotionGlobalDiscountApplies: false,
    };
    expect(globalDiscountLineCents(tenOff, 10)).toBe(0);
    expect(
      globalDiscountLineCents(
        { ...tenOff, discount: { kind: "price", salePriceCents: 900_000 } },
        10,
      ),
    ).toBe(0);
  });

  it("gives way to the product's own opt-out, which keeps it off every unit", () => {
    const optedOut = { ...pack, globalDiscountApplies: false };
    expect(globalDiscountLineCents(optedOut, 10)).toBe(0);
    expect(globalDiscountLineCents(units(optedOut, 3), 10)).toBe(0);
    // Without a promotion too.
    expect(
      globalDiscountLineCents(
        { unitPriceCents: 1_000_000, quantity: 1, globalDiscountApplies: false },
        10,
      ),
    ).toBe(0);
  });

  it("counts the units it reaches on a ticket, pooled", () => {
    const other = { unitPriceCents: 123_300, quantity: 1 };
    // A single unit of the pack takes the 10% like any other line.
    expect(cartTotals([pack, other], 10)).toEqual({
      listCents: 1_123_300,
      productDiscountCents: 0,
      globalDiscountCents: 112_330,
      totalCents: 1_010_970,
    });
    expect(globalDiscountUnits([pack, other])).toEqual([1, 1]);
    // Two flavours pooled into one pack take nothing; a third unit, which
    // pays list, takes its 10%.
    const flavours = [pack, units(pack, 2)];
    expect(globalDiscountUnits(flavours)).toEqual([0, 1]);
    expect(finalLineTotalsCents(flavours, 10)).toEqual([900_000, 1_800_000]);
    expect(globalDiscountUnits([pack, pack])).toEqual([0, 0]);
    // A pooled 2x1: the pair is the dearest units; the cheaper leftover
    // takes the global discount.
    const twoForOne = {
      discount: { kind: "nForM", buy: 2, pay: 1 } as const,
      promotionId: "promo-2x1",
      promotionGlobalDiscountApplies: false,
    };
    const mixed = [
      { unitPriceCents: 100_000, quantity: 2, ...twoForOne },
      { unitPriceCents: 90_000, quantity: 1, ...twoForOne },
    ];
    expect(globalDiscountUnits(mixed)).toEqual([0, 1]);
    expect(finalLineTotalsCents(mixed, 10)).toEqual([100_000, 81_000]);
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

describe("discountBreakdown", () => {
  /** Lines as recorded: each with what finalLineTotalsCents charged. */
  function recorded(
    lines: DiscountableLine[],
    globalDiscountPercent?: number,
  ): RecordedLine[] {
    const charged = finalLineTotalsCents(lines, globalDiscountPercent);
    return lines.map((line, index) => ({
      ...line,
      totalCents: charged[index]!,
    }));
  }
  // 2 x $ 4.800 at 2 x $ 8.000, not stacking with the global discount.
  const silk: DiscountableLine = {
    unitPriceCents: 480_000,
    quantity: 2,
    discount: { kind: "pack", units: 2, packPriceCents: 800_000 },
    promotionId: "promo-silk",
    globalDiscountApplies: false,
  };
  const cookies: DiscountableLine = { unitPriceCents: 150_000, quantity: 1 };

  it("splits each line's own discount from the global one, which only counts the lines it reached", () => {
    expect(discountBreakdown(recorded([silk, cookies], 10), 10)).toEqual({
      lines: [
        { listCents: 960_000, discountCents: 160_000, globalDiscountUnits: 0 },
        { listCents: 150_000, discountCents: 0, globalDiscountUnits: 1 },
      ],
      globalDiscount: { percent: 10, baseCents: 150_000, discountCents: 15_000 },
    });
  });

  it("counts the units a promotion that does not stack left to the global discount", () => {
    const { globalDiscountApplies: _optOut, ...pack } = silk;
    // Three units: the pack of two skips the 10%, the third pays list and
    // takes it.
    const notStacking = { ...pack, quantity: 3, promotionGlobalDiscountApplies: false };
    expect(discountBreakdown(recorded([notStacking, cookies], 10), 10)).toEqual({
      lines: [
        { listCents: 1_440_000, discountCents: 160_000, globalDiscountUnits: 1 },
        { listCents: 150_000, discountCents: 0, globalDiscountUnits: 1 },
      ],
      globalDiscount: { percent: 10, baseCents: 630_000, discountCents: 63_000 },
    });
  });

  it("takes the global discount on each line after its own discount", () => {
    // The same line without its opt-out: absent, the global discount applies.
    const { globalDiscountApplies: _optOut, ...stacking } = silk;
    expect(
      discountBreakdown(recorded([stacking, cookies], 10), 10)?.globalDiscount,
    ).toEqual({ percent: 10, baseCents: 950_000, discountCents: 95_000 });
  });

  it("gives each line of a pooled promotion its own share", () => {
    // Two flavours of a 2x1: the cheaper one is free, the dearer pays list.
    const promo = {
      discount: { kind: "nForM", buy: 2, pay: 1 } as const,
      promotionId: "promo-cookies",
    };
    const breakdown = discountBreakdown(
      recorded([
        { unitPriceCents: 100_000, quantity: 1, ...promo },
        { unitPriceCents: 90_000, quantity: 1, ...promo },
      ]),
      undefined,
    );
    expect(breakdown?.lines.map((line) => line.discountCents)).toEqual([
      0, 90_000,
    ]);
    expect(breakdown?.globalDiscount).toBeUndefined();
  });

  it("reports a global discount that reached no line", () => {
    expect(
      discountBreakdown(recorded([silk], 10), 10)?.globalDiscount,
    ).toEqual({ percent: 10, baseCents: 0, discountCents: 0 });
  });

  it("is undefined when the stored rules don't reproduce what a line charged", () => {
    // Lines recorded before discounts existed carry no charged total.
    expect(discountBreakdown([cookies], undefined)).toBeUndefined();
    // A returned line: a share of what was charged, without the rules.
    expect(
      discountBreakdown(
        [{ unitPriceCents: 480_000, quantity: 1, totalCents: 400_000 }],
        undefined,
      ),
    ).toBeUndefined();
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

describe("applyPromotions", () => {
  const cookies: Promotion = {
    id: "promo-cookies",
    name: "Galletitas 2 x $16.000",
    discount: { kind: "pack", units: 2, packPriceCents: 1_600_000 },
  };
  const brand: Promotion = {
    id: "promo-brand",
    name: "Marca X -10%",
    discount: { kind: "percent", percent: 10 },
    globalDiscountApplies: false,
  };
  const promotions = [brand, cookies];
  const product = (promotionId: string | undefined, unitPriceCents = 1_000_000) =>
    promotionId === undefined
      ? { unitPriceCents }
      : { unitPriceCents, promotionId };

  it("sells at list without a promotion, or with one the list no longer has", () => {
    expect(applyPromotions(product(undefined), promotions)).toEqual({});
    expect(applyPromotions(product("promo-deleted"), promotions)).toEqual({});
  });

  it("takes the promotion the product belongs to, with its opt-out", () => {
    expect(applyPromotions(product("promo-cookies"), promotions)).toEqual({
      discount: cookies.discount,
      promotionId: "promo-cookies",
    });
    expect(applyPromotions(product("promo-brand"), promotions)).toEqual({
      discount: brand.discount,
      promotionId: "promo-brand",
      promotionGlobalDiscountApplies: false,
    });
  });

  it("honours a legacy own discount on a product without a promotion", () => {
    const own: ProductDiscount = { kind: "percent", percent: 5 };
    expect(
      applyPromotions({ ...product(undefined), discount: own }, promotions),
    ).toEqual({ discount: own });
    expect(
      applyPromotions(
        { ...product(undefined), discount: own, globalDiscountApplies: false },
        promotions,
      ),
    ).toEqual({ discount: own, globalDiscountApplies: false });
    // The promotion wins over the legacy copy once the product has one.
    expect(
      applyPromotions({ ...product("promo-brand"), discount: own }, promotions),
    ).toEqual({
      discount: brand.discount,
      promotionId: "promo-brand",
      promotionGlobalDiscountApplies: false,
    });
  });

  it("skips a promotion that is not a discount at this list price", () => {
    // 2 x $16.000 on a $7.000 item would charge more than list: list price.
    expect(
      applyPromotions(product("promo-cookies", 700_000), promotions),
    ).toEqual({});
    // ...and falls back to the legacy own discount if there is one.
    const own: ProductDiscount = { kind: "percent", percent: 5 };
    expect(
      applyPromotions(
        { ...product("promo-cookies", 700_000), discount: own },
        promotions,
      ),
    ).toEqual({ discount: own });
  });

  it("keeps the product's opt-out apart from the promotion's", () => {
    expect(
      applyPromotions(
        { ...product("promo-cookies"), globalDiscountApplies: false },
        promotions,
      ),
    ).toEqual({
      discount: cookies.discount,
      promotionId: "promo-cookies",
      globalDiscountApplies: false,
    });
    expect(
      applyPromotions(
        { ...product("promo-brand"), globalDiscountApplies: false },
        promotions,
      ),
    ).toEqual({
      discount: brand.discount,
      promotionId: "promo-brand",
      globalDiscountApplies: false,
      promotionGlobalDiscountApplies: false,
    });
    expect(
      applyPromotions(
        { ...product(undefined), globalDiscountApplies: false },
        promotions,
      ),
    ).toEqual({ globalDiscountApplies: false });
  });
});
