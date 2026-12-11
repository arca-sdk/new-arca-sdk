/** What a product leaves per unit sold at its list price. */
export interface ProfitMargin {
  /** List price minus cost; negative when it sells below what it costs. */
  profitCents: number;
  /**
   * The share of the price that is profit, in percent: bought at $ 60 and
   * sold at $ 100 is 40. The number the reports use, since it adds up
   * across products and compares with a discount or a card fee.
   */
  marginPercent: number;
  /**
   * The profit over the cost, in percent: 66,7 for the same product. What a
   * price is set with ("cost plus 40%"), so only the forms where the price
   * is typed show it. Undefined for a cost of zero.
   */
  markupPercent: number | undefined;
}

/**
 * The profit and the margin of a product at its list price, before any
 * promotion or whole-ticket discount. Price and cost both include IVA (see
 * `costPriceCents` in the schema), so they compare as they are. Undefined
 * without a cost, and for an article without a price of its own (it is
 * priced by its scale label, see sellsByScaleLabel).
 */
export function profitMarginOf(product: {
  unitPriceCents: number;
  costPriceCents?: number;
}): ProfitMargin | undefined {
  const { unitPriceCents, costPriceCents } = product;
  if (costPriceCents === undefined || unitPriceCents <= 0) return undefined;
  const profitCents = unitPriceCents - costPriceCents;
  return {
    profitCents,
    marginPercent: (profitCents / unitPriceCents) * 100,
    markupPercent:
      costPriceCents > 0 ? (profitCents / costPriceCents) * 100 : undefined,
  };
}

/**
 * What one unit of a ticket line cost the business, given the product it
 * sells: the cost the line is recorded with (`unitCostCents` on the line).
 * An ordinary line costs what its product does. A scale label (the line has
 * a `productBarcode`) is priced by what it weighs, so it costs the same
 * share of its own amount that the product's cost is of the product's
 * price: 400 g of an article bought at $ 6.000 and sold at $ 10.000 the
 * kilo is a $ 4.000 line that cost $ 2.400. Undefined when the product has
 * no cost, or for a label of an article without a price of its own (its
 * amount comes from the scale, so nothing says how much it weighs).
 */
export function unitCostOfLine(
  line: { unitPriceCents: number; productBarcode?: string | undefined },
  product: { unitPriceCents: number; costPriceCents?: number | undefined },
): number | undefined {
  if (product.costPriceCents === undefined) return undefined;
  if (line.productBarcode === undefined) return product.costPriceCents;
  if (product.unitPriceCents <= 0) return undefined;
  return Math.round(
    (line.unitPriceCents * product.costPriceCents) / product.unitPriceCents,
  );
}

const percent = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });

/**
 * "28,6%" for a margin (or a markup) of 28.57; "-12%" for a product sold
 * below cost.
 */
export function formatMarginPercent(marginPercent: number): string {
  // A loss that rounds to nothing must not read "-0%".
  const rounded = Math.round(marginPercent * 10) / 10;
  return `${percent.format(rounded === 0 ? 0 : rounded)}%`;
}
