/**
 * Discount rules and arithmetic shared by the cart, the invoice math and the
 * server. All money is integer ARS cents and every percentage is an integer
 * between 1 and 99, so a line can never be discounted down past zero and the
 * math stays exact (half-even rounding, ARCA's own criterion, §6).
 */

/**
 * A product-level discount, stored on the catalog product:
 * - `percent`: a percentage off the line total (e.g. 20%).
 * - `price`: a lower sale price per unit (e.g. $129 → $99).
 * - `nForM`: "lleva N, paga M" — every full group of `buy` units charges only
 *   `pay` of them; leftover units pay full price. 2x1 is buy 2 / pay 1, 3x2 is
 *   buy 3 / pay 2, 3x1 is buy 3 / pay 1.
 */
export type ProductDiscount =
  | { kind: "percent"; percent: number }
  | { kind: "price"; salePriceCents: number }
  | { kind: "nForM"; buy: number; pay: number };

/** An NxM promo must charge fewer units than it hands over. */
export function isValidNForM(buy: number, pay: number): boolean {
  return (
    Number.isInteger(buy) &&
    Number.isInteger(pay) &&
    buy >= 2 &&
    pay >= 1 &&
    pay < buy
  );
}

export interface DiscountableLine {
  unitPriceCents: number;
  quantity: number;
  discount?: ProductDiscount;
  /**
   * Whether a whole-ticket discount (e.g. for paying cash) also applies to
   * this line on top of its own discount. Absent → it applies; the catalog
   * opts a product out explicitly ("this one is already 2x1").
   */
  globalDiscountApplies?: boolean;
}

/** Whole-ticket and per-product percentages are integer 1–99. */
export function isValidDiscountPercent(percent: number): boolean {
  return Number.isInteger(percent) && percent >= 1 && percent <= 99;
}

/**
 * Rounds n/d to the nearest integer, ties to even — the service's own
 * criterion (§6, "Round Half Even"). Exact integer arithmetic, no floats.
 */
export function divideHalfEven(n: number, d: number): number {
  const q = Math.floor(n / d);
  const r = n - q * d;
  if (2 * r > d) return q + 1;
  if (2 * r < d) return q;
  return q % 2 === 0 ? q : q + 1;
}

/** List total before any discount. */
export function listLineTotalCents(line: DiscountableLine): number {
  return line.unitPriceCents * line.quantity;
}

/** Line total after the product's own discount, before any global discount. */
export function discountedLineTotalCents(line: DiscountableLine): number {
  const list = listLineTotalCents(line);
  const discount = line.discount;
  if (!discount) return list;
  switch (discount.kind) {
    case "percent":
      return list - divideHalfEven(list * discount.percent, 100);
    case "price":
      return discount.salePriceCents * line.quantity;
    case "nForM": {
      const groups = Math.floor(line.quantity / discount.buy);
      const chargedUnits =
        groups * discount.pay + (line.quantity % discount.buy);
      return line.unitPriceCents * chargedUnits;
    }
  }
}

/**
 * The whole-ticket discount taken off this line: a percentage of the already
 * product-discounted total, or zero when the line opted out. Computed per line
 * (not on the cart sum) so lines with different IVA rates keep exact buckets.
 */
export function globalDiscountLineCents(
  line: DiscountableLine,
  globalDiscountPercent: number | undefined,
): number {
  if (globalDiscountPercent === undefined) return 0;
  if (line.globalDiscountApplies === false) return 0;
  return divideHalfEven(
    discountedLineTotalCents(line) * globalDiscountPercent,
    100,
  );
}

/** What the customer pays for the line after both discounts. */
export function finalLineTotalCents(
  line: DiscountableLine,
  globalDiscountPercent: number | undefined,
): number {
  return (
    discountedLineTotalCents(line) -
    globalDiscountLineCents(line, globalDiscountPercent)
  );
}

export interface CartTotals {
  /** Sum of list prices, before any discount. */
  listCents: number;
  productDiscountCents: number;
  globalDiscountCents: number;
  /** What the customer pays: list − product discounts − global discount. */
  totalCents: number;
}

export function cartTotals(
  lines: readonly DiscountableLine[],
  globalDiscountPercent?: number,
): CartTotals {
  let listCents = 0;
  let productDiscountCents = 0;
  let globalDiscountCents = 0;
  for (const line of lines) {
    const list = listLineTotalCents(line);
    const discounted = discountedLineTotalCents(line);
    listCents += list;
    productDiscountCents += list - discounted;
    globalDiscountCents += globalDiscountLineCents(line, globalDiscountPercent);
  }
  return {
    listCents,
    productDiscountCents,
    globalDiscountCents,
    totalCents: listCents - productDiscountCents - globalDiscountCents,
  };
}

const currency = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
});

/** Short badge text for a discount: "-20%", "Oferta $ 99,00", "2x1", "3x2". */
export function discountLabel(discount: ProductDiscount): string {
  switch (discount.kind) {
    case "percent":
      return `-${discount.percent}%`;
    case "price":
      return `Oferta ${currency.format(discount.salePriceCents / 100)}`;
    case "nForM":
      return `${discount.buy}x${discount.pay}`;
  }
}
