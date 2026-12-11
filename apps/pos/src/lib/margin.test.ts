import { describe, expect, it } from "vitest";
import {
  formatMarginPercent,
  profitMarginOf,
  unitCostOfLine,
} from "./margin.ts";

describe("profitMarginOf", () => {
  it("is the share of the price that is profit", () => {
    const margin = profitMarginOf({ unitPriceCents: 10_000, costPriceCents: 6_000 });
    expect(margin?.profitCents).toBe(4_000);
    expect(margin?.marginPercent).toBe(40);
    // The same profit over what the product cost.
    expect(margin?.markupPercent).toBeCloseTo(66.67, 2);
  });

  it("goes negative when the product sells below its cost", () => {
    expect(
      profitMarginOf({ unitPriceCents: 10_000, costPriceCents: 12_500 }),
    ).toEqual({ profitCents: -2_500, marginPercent: -25, markupPercent: -20 });
  });

  it("is undefined without a cost", () => {
    expect(profitMarginOf({ unitPriceCents: 10_000 })).toBeUndefined();
  });

  it("is undefined for an article priced by its scale label", () => {
    expect(
      profitMarginOf({ unitPriceCents: 0, costPriceCents: 6_000 }),
    ).toBeUndefined();
  });
});

describe("unitCostOfLine", () => {
  const product = { unitPriceCents: 1_000_000, costPriceCents: 600_000 };

  it("is the product's cost for an ordinary line", () => {
    expect(unitCostOfLine({ unitPriceCents: 1_000_000 }, product)).toBe(600_000);
  });

  it("keeps the product's cost when the line was priced before a price change", () => {
    expect(unitCostOfLine({ unitPriceCents: 900_000 }, product)).toBe(600_000);
  });

  it("is the same share of a scale label's amount as the cost is of the price", () => {
    // 400 g of an article sold at $ 10.000 the kilo.
    expect(
      unitCostOfLine({ unitPriceCents: 400_000, productBarcode: "200209" }, product),
    ).toBe(240_000);
  });

  it("is undefined without a cost on the product", () => {
    expect(
      unitCostOfLine({ unitPriceCents: 1_000_000 }, { unitPriceCents: 1_000_000 }),
    ).toBeUndefined();
  });

  it("is undefined for a label of an article priced by the scale", () => {
    expect(
      unitCostOfLine(
        { unitPriceCents: 400_000, productBarcode: "200209" },
        { unitPriceCents: 0, costPriceCents: 600_000 },
      ),
    ).toBeUndefined();
  });
});

describe("formatMarginPercent", () => {
  it("keeps one decimal, with a comma", () => {
    expect(formatMarginPercent(200 / 7)).toBe("28,6%");
  });

  it("drops a decimal that is zero", () => {
    expect(formatMarginPercent(40)).toBe("40%");
  });

  it("shows a loss with its sign", () => {
    expect(formatMarginPercent(-25)).toBe("-25%");
  });

  it("never reads minus zero", () => {
    expect(formatMarginPercent(-0.04)).toBe("0%");
  });
});
