/**
 * Invoice-class rules, discount arithmetic and IVA math shared by the
 * point-of-sale apps (browser UI and server functions), and the Spanish
 * explanations they give of ARCA's failures.
 *
 * Browser-safe by design: this module backs the `@arca-sdk/core/invoice`
 * subpath export and must never import Node-only modules (node-forge,
 * xmldom, node builtins). Source: docs/arca-wsfev1-reference.md (WSFEv1
 * manual).
 */

import { normalizeCuit } from "./cuit";
import {
  ArcaAmbiguousEmissionError,
  ArcaAuthError,
  ArcaEmissionPendingError,
  ArcaSoapFaultError,
  describeErrorChain,
  unreachableArcaError,
} from "./errors";
import {
  formatCents,
  formatCuit,
  isValidNetContent,
  type NetContent,
} from "./format";
import type { FEDetRequest } from "./wsfe/types.generated";

/* -------------------------------------------------------------------------
 * Discounts. All money is integer ARS cents and every percentage is an
 * integer between 1 and 99, so a line can never be discounted down past zero
 * and the math stays exact (half-even rounding, ARCA's own criterion, §6).
 * ------------------------------------------------------------------------- */

/**
 * A discount rule:
 * - `percent`: a percentage off the line total (e.g. 20%).
 * - `price`: a lower sale price per unit (e.g. $129 → $99).
 * - `nForM`: "lleva N, paga M" — every full group of `buy` units charges only
 *   `pay` of them; leftover units pay full price. 2x1 is buy 2 / pay 1, 3x2 is
 *   buy 3 / pay 2, 3x1 is buy 3 / pay 1.
 * - `pack`: "N x $P" — every full group of `units` units is charged
 *   `packPriceCents` in total (a $10.000 item at 2 x $16.000 sells the pair
 *   for $16.000, i.e. $8.000 each); leftover units pay full price, like NxM.
 *
 * The rule of a {@link Promotion}, stored once and applied to every product
 * that belongs to it.
 */
export type ProductDiscount =
  | { kind: "percent"; percent: number }
  | { kind: "price"; salePriceCents: number }
  | { kind: "nForM"; buy: number; pay: number }
  | { kind: "pack"; units: number; packPriceCents: number };

/** A promo whose units pool across the lines of one promotion. */
type PoolableDiscount = Extract<ProductDiscount, { kind: "nForM" | "pack" }>;

/* -------------------------------------------------------------------------
 * Promotions. A promotion is a discount rule stored once and applied to the
 * products that belong to it, so a brand's four cookie flavours share one
 * 2 x $16.000 without each product repeating the rule — and the register
 * pools their units. A product belongs to at most one promotion, so there
 * is never a priority to resolve: the product editor shows one, the ticket
 * names one, the shelf label can print one.
 * ------------------------------------------------------------------------- */

/** Longest promotion name the catalog accepts, in characters. */
export const PROMOTION_NAME_MAX_LENGTH = 60;

/**
 * A discount rule stored once and applied to every product on sale that
 * belongs to it. The only place a discount lives. `id` is whatever
 * identifies it in the store (a Convex id): a product points at it, and the
 * ticket pools NxM and pack units across the lines that share it.
 */
export interface Promotion {
  id: string;
  name: string;
  discount: ProductDiscount;
  /**
   * Whether the whole-ticket discount stacks on the units this promotion
   * discounts. Absent → it does; false leaves those units out, while the
   * ones it does not reach (one unit of a 2 x $16.000, the leftover of a
   * 2x1) still take it.
   */
  globalDiscountApplies?: boolean;
}

/** What {@link applyPromotions} needs to know about a product. */
export interface PromotableProduct {
  unitPriceCents: number;
  /** The promotion the product belongs to, if any. */
  promotionId?: string;
  /**
   * A discount stored on the product itself, from before promotions
   * existed. Honoured until the catalog converts it into a promotion of
   * its own (the POS offers that conversion); never edited.
   */
  discount?: ProductDiscount;
  /**
   * Whether the whole-ticket discount reaches the product at all. Absent →
   * it does; false keeps it off every unit, with or without a promotion
   * (a product sold at a thin margin).
   */
  globalDiscountApplies?: boolean;
}

/** The discount a product sells with, and the promotion it came from. */
export interface AppliedDiscount {
  discount?: ProductDiscount;
  /** Set when `discount` came from a promotion (not a legacy own discount). */
  promotionId?: string;
  /** The product's opt-out (see {@link PromotableProduct}). */
  globalDiscountApplies?: boolean;
  /** The promotion's opt-out (see {@link Promotion}). */
  promotionGlobalDiscountApplies?: boolean;
}

/**
 * Decides the discount a product sells with: the promotion it belongs to,
 * else (for a product not yet converted) its legacy own discount. A
 * promotion that is not a real discount at this list price (a sale price
 * or a pack above list, after the price moved) is skipped, like the
 * catalog import drops a stale discount; so is a promotion the list no
 * longer has (deleted while the product still pointed at it). The
 * product's and the promotion's whole-ticket opt-outs travel separately:
 * the first keeps the discount off the whole line, the second only off the
 * units the promotion discounts.
 */
export function applyPromotions(
  product: PromotableProduct,
  promotions: readonly Promotion[],
): AppliedDiscount {
  const optedOut =
    product.globalDiscountApplies === false
      ? { globalDiscountApplies: false }
      : {};
  const promotion =
    product.promotionId === undefined
      ? undefined
      : promotions.find((candidate) => candidate.id === product.promotionId);
  if (
    promotion &&
    isValidProductDiscount(promotion.discount, product.unitPriceCents)
  ) {
    return {
      discount: promotion.discount,
      promotionId: promotion.id,
      ...optedOut,
      ...(promotion.globalDiscountApplies === false
        ? { promotionGlobalDiscountApplies: false }
        : {}),
    };
  }
  if (product.discount) return { discount: product.discount, ...optedOut };
  return optedOut;
}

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

/**
 * A pack promo must hand over at least two units for a whole number of cents,
 * and charge less for them than the list price does — otherwise it is not a
 * discount. Needs the list price, unlike {@link isValidNForM}.
 */
export function isValidPack(
  units: number,
  packPriceCents: number,
  unitPriceCents: number,
): boolean {
  return (
    Number.isInteger(units) &&
    units >= 2 &&
    Number.isInteger(packPriceCents) &&
    packPriceCents > 0 &&
    packPriceCents < units * unitPriceCents
  );
}

export interface DiscountableLine {
  unitPriceCents: number;
  quantity: number;
  discount?: ProductDiscount;
  /**
   * The promotion `discount` came from, when it did (see
   * {@link applyPromotions}). Lines of one promotion pool their units for an
   * NxM or pack rule; a product's own discount never pools.
   */
  promotionId?: string;
  /**
   * Whether a whole-ticket discount (e.g. for paying cash) reaches this line
   * at all. Absent → it does; false keeps it off every unit: the product
   * opts out, or, on a ticket recorded before a promotion could stack on
   * part of a line, the promotion did.
   */
  globalDiscountApplies?: boolean;
  /**
   * Whether the whole-ticket discount also reaches the units the line's
   * promotion discounted (see {@link Promotion}). Absent → it does; false
   * leaves it only the units the promotion did not group, which pay list
   * price.
   */
  promotionGlobalDiscountApplies?: boolean;
}

/** Whole-ticket and per-product percentages are integer 1–99. */
export function isValidDiscountPercent(percent: number): boolean {
  return Number.isInteger(percent) && percent >= 1 && percent <= 99;
}

/**
 * Validates a catalog discount against its product's list price, throwing the
 * user-facing reason when it is inconsistent. Shared by the Convex mutations
 * that store products and by the forms that edit them, so both sides reject
 * exactly the same input.
 */
export function assertValidProductDiscount(
  discount: ProductDiscount | undefined,
  unitPriceCents: number,
): void {
  const problem = productDiscountProblem(discount, unitPriceCents);
  if (problem) throw new Error(PRODUCT_DISCOUNT_MESSAGES[problem]);
}

export const PRODUCT_DISCOUNT_MESSAGES = {
  "percent": "El porcentaje de descuento debe ser un entero entre 1 y 99.",
  "price": "El precio de oferta debe ser mayor a cero.",
  "above-list": "El precio de oferta debe ser menor al precio de lista.",
  "nForM": "La promo NxM debe cobrar menos unidades de las que se llevan (ej. 2x1, 3x2).",
  "pack-units": "La promo por cantidad debe ser de al menos 2 unidades.",
  "pack-price": "El precio del pack debe ser mayor a cero.",
  "pack-above-list": "El precio del pack debe ser menor a las unidades al precio de lista.",
} as const;

/** A stable reason both the form and the server can describe without throwing. */
export function productDiscountProblem(
  discount: ProductDiscount | undefined,
  unitPriceCents: number,
): keyof typeof PRODUCT_DISCOUNT_MESSAGES | undefined {
  if (!discount) return;
  switch (discount.kind) {
    case "percent":
      if (!isValidDiscountPercent(discount.percent)) {
        return "percent";
      }
      return;
    case "price":
      if (
        !Number.isInteger(discount.salePriceCents) ||
        discount.salePriceCents <= 0
      ) {
        return "price";
      }
      if (discount.salePriceCents >= unitPriceCents) {
        return "above-list";
      }
      return;
    case "nForM":
      if (!isValidNForM(discount.buy, discount.pay)) {
        return "nForM";
      }
      return;
    case "pack":
      if (!Number.isInteger(discount.units) || discount.units < 2) {
        return "pack-units";
      }
      if (
        !Number.isInteger(discount.packPriceCents) ||
        discount.packPriceCents <= 0
      ) {
        return "pack-price";
      }
      if (discount.packPriceCents >= discount.units * unitPriceCents) {
        return "pack-above-list";
      }
      return;
  }
}

/**
 * Whether a stored discount still makes sense against `unitPriceCents`: the
 * same rules as {@link assertValidProductDiscount}, as a boolean. Used where
 * the list price changes underneath an existing discount (a catalog import)
 * to drop a promo that is no longer one, e.g. a 2 x $16.000 pack after the
 * unit price fell to $7.000.
 */
export function isValidProductDiscount(
  discount: ProductDiscount | undefined,
  unitPriceCents: number,
): boolean {
  return productDiscountProblem(discount, unitPriceCents) === undefined;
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

/**
 * Line total after the product's own discount, before any global discount,
 * for a line on its own. On a ticket, a promotion may pool this line with
 * others (see {@link discountedLineTotalsCents}); use that for cart math
 * and keep this for a single line's own price.
 */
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
    case "pack": {
      const packs = Math.floor(line.quantity / discount.units);
      const leftover = line.quantity % discount.units;
      return packs * discount.packPriceCents + leftover * line.unitPriceCents;
    }
  }
}

/**
 * A line priced by its own discount: the total, and how many of its units
 * the discount left at list price — every unit without one, the leftover
 * outside an NxM run or a pack, none under a percentage or a sale price.
 * The leftover is what a promotion that does not stack still leaves to the
 * whole-ticket discount.
 */
interface LinePricing {
  cents: number;
  listPriceUnits: number;
}

/** {@link LinePricing} of a line on its own, like {@link discountedLineTotalCents}. */
function linePricing(line: DiscountableLine): LinePricing {
  const cents = discountedLineTotalCents(line);
  const discount = line.discount;
  if (!discount) return { cents, listPriceUnits: line.quantity };
  switch (discount.kind) {
    case "percent":
    case "price":
      return { cents, listPriceUnits: 0 };
    case "nForM":
      return { cents, listPriceUnits: line.quantity % discount.buy };
    case "pack":
      return { cents, listPriceUnits: line.quantity % discount.units };
  }
}

/**
 * The key under which a line pools with other lines: the promotion it was
 * priced by, and only for the NxM and pack rules, which count units.
 */
function promoPoolKey(line: DiscountableLine): string | undefined {
  const kind = line.discount?.kind;
  if (line.promotionId === undefined) return undefined;
  return kind === "nForM" || kind === "pack" ? line.promotionId : undefined;
}

/**
 * Splits `total` among `weights` in proportion, in whole cents that add up
 * to `total` exactly: each cumulative share is floored, so every piece is
 * within one cent of its ideal and the last one absorbs the remainder.
 * BigInt because total × weight can pass 2^53 with catalog-sized amounts.
 */
function splitProportionally(
  total: number,
  weights: readonly number[],
): number[] {
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  if (weightSum === 0) {
    return weights.map((_, i) => (i === weights.length - 1 ? total : 0));
  }
  const shares: number[] = [];
  let cumulativeWeight = 0n;
  let cumulativeShare = 0;
  for (const weight of weights) {
    cumulativeWeight += BigInt(weight);
    const cumulative = Number(
      (BigInt(total) * cumulativeWeight) / BigInt(weightSum),
    );
    shares.push(cumulative - cumulativeShare);
    cumulativeShare = cumulative;
  }
  return shares;
}

/**
 * Number of free units among the first `n` units of a sequence grouped in
 * runs of `buy`, where the last `buy − pay` units of every run are free.
 */
function freeUnitsBefore(n: number, buy: number, pay: number): number {
  return Math.floor(n / buy) * (buy - pay) + Math.max(0, (n % buy) - pay);
}

/**
 * Pricing of lines that share one promotion, pooled: the rule counts the
 * units of all of them together. The units are ordered from dearest to
 * cheapest (ties keep ticket order) and grouped in that order, so the
 * cheapest units are the leftover that pays list price. Inside an NxM run
 * the cheapest units of the run are the free ones ("se bonifica la unidad
 * de menor valor"); a pack is made of the dearest units, and its price is
 * split among the lines that fed it in proportion to the list value they
 * put in, so equal prices split evenly and the pieces add up exactly. This
 * is the grouping that charges the customer least, so pooling never costs
 * more than pricing each line on its own.
 */
function pooledLinePricing(
  members: readonly DiscountableLine[],
  discount: PoolableDiscount,
): LinePricing[] {
  const quantity = members.reduce((sum, line) => sum + line.quantity, 0);
  const dearestFirst = members
    .map((_, index) => index)
    .sort(
      (a, b) =>
        members[b]!.unitPriceCents - members[a]!.unitPriceCents || a - b,
    );
  const pricing = members.map((line) => ({
    cents: listLineTotalCents(line),
    listPriceUnits: line.quantity,
  }));

  if (discount.kind === "nForM") {
    // Only complete runs discount; the tail of the sequence pays list.
    const grouped = Math.floor(quantity / discount.buy) * discount.buy;
    let start = 0;
    for (const index of dearestFirst) {
      const line = members[index]!;
      const end = start + line.quantity;
      const free =
        freeUnitsBefore(Math.min(end, grouped), discount.buy, discount.pay) -
        freeUnitsBefore(Math.min(start, grouped), discount.buy, discount.pay);
      pricing[index] = {
        cents: (line.quantity - free) * line.unitPriceCents,
        listPriceUnits: Math.max(0, end - Math.max(start, grouped)),
      };
      start = end;
    }
    return pricing;
  }

  const packs = Math.floor(quantity / discount.units);
  if (packs === 0) return pricing;
  let packedUnits = packs * discount.units;
  const packedByLine = members.map(() => 0);
  for (const index of dearestFirst) {
    if (packedUnits === 0) break;
    const take = Math.min(packedUnits, members[index]!.quantity);
    packedByLine[index] = take;
    packedUnits -= take;
  }
  const shares = splitProportionally(
    packs * discount.packPriceCents,
    dearestFirst.map(
      (index) => packedByLine[index]! * members[index]!.unitPriceCents,
    ),
  );
  dearestFirst.forEach((index, position) => {
    const line = members[index]!;
    const leftover = line.quantity - packedByLine[index]!;
    pricing[index] = {
      cents: leftover * line.unitPriceCents + shares[position]!,
      listPriceUnits: leftover,
    };
  });
  return pricing;
}

/**
 * {@link LinePricing} of every line, in ticket order, with the lines of one
 * promotion pooled (see {@link discountedLineTotalsCents}).
 */
function ticketPricing(lines: readonly DiscountableLine[]): LinePricing[] {
  const pricing = lines.map((line) => linePricing(line));
  const pools = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const key = promoPoolKey(line);
    if (key === undefined) return;
    const members = pools.get(key);
    if (members) members.push(index);
    else pools.set(key, [index]);
  });
  for (const members of pools.values()) {
    if (members.length < 2) continue;
    const pooled = pooledLinePricing(
      members.map((index) => lines[index]!),
      lines[members[0]!]!.discount as PoolableDiscount,
    );
    members.forEach((index, position) => {
      pricing[index] = pooled[position]!;
    });
  }
  return pricing;
}

/**
 * Line totals after each product's own discount, in ticket order. Unlike
 * {@link discountedLineTotalCents} this sees the whole ticket: lines priced
 * by the same promotion pool their units, so two flavours of a 2x1 cookie
 * count as one pair and four flavours of a 2 x $16.000 pack make two packs.
 * Lines without a promotion, or alone in theirs, price as on their own.
 */
export function discountedLineTotalsCents(
  lines: readonly DiscountableLine[],
): number[] {
  return ticketPricing(lines).map((pricing) => pricing.cents);
}

/**
 * The units of a priced line the whole-ticket discount reaches: every unit,
 * none when the line opts out and, when its promotion does not stack, only
 * the ones the promotion left at list price.
 */
function globalDiscountUnitsOf(
  line: DiscountableLine,
  pricing: LinePricing,
): number {
  if (line.globalDiscountApplies === false) return 0;
  if (line.promotionGlobalDiscountApplies === false) {
    return pricing.listPriceUnits;
  }
  return line.quantity;
}

/**
 * What the whole-ticket discount is a percentage of on a priced line: the
 * line after its own discount when it reaches every unit, else the units it
 * reaches, which pay list price.
 */
function globalDiscountBaseCents(
  line: DiscountableLine,
  pricing: LinePricing,
): number {
  const units = globalDiscountUnitsOf(line, pricing);
  return units === line.quantity ? pricing.cents : units * line.unitPriceCents;
}

/**
 * The whole-ticket discount on a priced line. Computed per line (not on the
 * cart sum) so lines with different IVA rates keep exact buckets.
 */
function globalDiscountOnCents(
  line: DiscountableLine,
  pricing: LinePricing,
  globalDiscountPercent: number | undefined,
): number {
  if (globalDiscountPercent === undefined) return 0;
  return divideHalfEven(
    globalDiscountBaseCents(line, pricing) * globalDiscountPercent,
    100,
  );
}

/**
 * How many units of each line the whole-ticket discount reaches, in ticket
 * order, with promotions pooled across lines: every unit, none for a line
 * that opts out and, under a promotion that does not stack, only the ones
 * the promotion left at list price (1 unit of a 2 x $16.000 takes it, 2 do
 * not).
 */
export function globalDiscountUnits(
  lines: readonly DiscountableLine[],
): number[] {
  return ticketPricing(lines).map((pricing, index) =>
    globalDiscountUnitsOf(lines[index]!, pricing),
  );
}

/**
 * The whole-ticket discount taken off this line: a percentage of the already
 * product-discounted total, of only the units a promotion that does not
 * stack left at list price, or zero when the line opted out. For a line on
 * its own, like {@link discountedLineTotalCents}.
 */
export function globalDiscountLineCents(
  line: DiscountableLine,
  globalDiscountPercent: number | undefined,
): number {
  return globalDiscountOnCents(line, linePricing(line), globalDiscountPercent);
}

/**
 * What the customer pays for the line after both discounts, for a line on
 * its own. Ticket math goes through {@link finalLineTotalsCents}, which
 * pools promotions across lines.
 */
export function finalLineTotalCents(
  line: DiscountableLine,
  globalDiscountPercent: number | undefined,
): number {
  return (
    discountedLineTotalCents(line) -
    globalDiscountLineCents(line, globalDiscountPercent)
  );
}

/**
 * What the customer pays for each line after both discounts, in ticket
 * order, with promotions pooled across lines. This is what the recorded
 * ticket lines and the IVA buckets are built from.
 */
export function finalLineTotalsCents(
  lines: readonly DiscountableLine[],
  globalDiscountPercent: number | undefined,
): number[] {
  return ticketPricing(lines).map(
    (pricing, index) =>
      pricing.cents -
      globalDiscountOnCents(lines[index]!, pricing, globalDiscountPercent),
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
  const pricing = ticketPricing(lines);
  lines.forEach((line, index) => {
    const list = listLineTotalCents(line);
    listCents += list;
    productDiscountCents += list - pricing[index]!.cents;
    globalDiscountCents += globalDiscountOnCents(
      line,
      pricing[index]!,
      globalDiscountPercent,
    );
  });
  return {
    listCents,
    productDiscountCents,
    globalDiscountCents,
    totalCents: listCents - productDiscountCents - globalDiscountCents,
  };
}

/** A line of a recorded ticket: its pricing rules and what it charged. */
export interface RecordedLine extends DiscountableLine {
  /** Absent on lines recorded before discounts existed. */
  totalCents?: number;
}

/**
 * How a recorded ticket went from list price to what it charged, so the
 * ticket can show each discount: per line, what its own discount took off
 * and how much of it the whole-ticket discount reached; per ticket, the
 * whole-ticket discount and the amount it was a percentage of.
 */
export interface DiscountBreakdown {
  /** In ticket order. */
  lines: {
    listCents: number;
    /** What the line's own discount (its promotion) took off; 0 without one. */
    discountCents: number;
    /**
     * How many of the line's units the whole-ticket discount reached (see
     * {@link globalDiscountUnits}); fewer than the line's quantity when it
     * left some or all of them out.
     */
    globalDiscountUnits: number;
  }[];
  /** Absent when the ticket had no whole-ticket discount. */
  globalDiscount?: {
    percent: number;
    /** What it reached, after the lines' own discounts. */
    baseCents: number;
    discountCents: number;
  };
}

/**
 * Rebuilds the {@link DiscountBreakdown} of a recorded ticket from the rules
 * stored on its lines. Only when those rules reproduce every line's charged
 * total exactly, so the discounts a ticket shows always add up to what it
 * charged; undefined otherwise: lines recorded before discounts existed, a
 * return (its lines carry a share of what was charged, not the rules), or a
 * ticket priced by rules that have changed since.
 */
export function discountBreakdown(
  lines: readonly RecordedLine[],
  globalDiscountPercent: number | undefined,
): DiscountBreakdown | undefined {
  const pricing = ticketPricing(lines);
  const globalCents = lines.map((line, index) =>
    globalDiscountOnCents(line, pricing[index]!, globalDiscountPercent),
  );
  if (
    lines.some(
      (line, index) =>
        line.totalCents !== pricing[index]!.cents - globalCents[index]!,
    )
  ) {
    return undefined;
  }
  const breakdown: DiscountBreakdown = {
    lines: lines.map((line, index) => ({
      listCents: listLineTotalCents(line),
      discountCents: listLineTotalCents(line) - pricing[index]!.cents,
      globalDiscountUnits: globalDiscountUnitsOf(line, pricing[index]!),
    })),
  };
  if (globalDiscountPercent !== undefined) {
    breakdown.globalDiscount = {
      percent: globalDiscountPercent,
      baseCents: lines.reduce(
        (sum, line, index) =>
          sum + globalDiscountBaseCents(line, pricing[index]!),
        0,
      ),
      discountCents: globalCents.reduce((sum, cents) => sum + cents, 0),
    };
  }
  return breakdown;
}

/**
 * Short badge text for a discount: "-20%", "Oferta $ 99,00", "2x1", "3x2",
 * "2 x $ 16.000,00".
 */
export function discountLabel(discount: ProductDiscount): string {
  switch (discount.kind) {
    case "percent":
      return `-${discount.percent}%`;
    case "price":
      return `Oferta ${formatCents(discount.salePriceCents)}`;
    case "nForM":
      return `${discount.buy}x${discount.pay}`;
    case "pack":
      return `${discount.units} x ${formatCents(discount.packPriceCents)}`;
  }
}

/* -------------------------------------------------------------------------
 * Invoice classes and IVA arithmetic.
 * ------------------------------------------------------------------------- */

/** The issuer's condition before IVA, as stored in the ARCA config. */
export type IssuerIvaCondition = "monotributo" | "responsable_inscripto";

/**
 * "ALEY" is Factura A con leyenda "Operación sujeta a retención" (RG 5477):
 * its own CbteTipo family (51/52/53/54, the ids the retired Factura M used),
 * with class-A receiver rules and the leyenda printed on the voucher.
 */
export type InvoiceClass = "A" | "ALEY" | "B" | "C";

/** CbteTipo per invoice class (§3.1: 1 = Factura A, 51 = A con leyenda, 6 = B, 11 = C). */
export const VOUCHER_TYPE_BY_CLASS: Record<InvoiceClass, number> = {
  A: 1,
  ALEY: 51,
  B: 6,
  C: 11,
};

/** True for the class-A family (plain A and A con leyenda), which shares receiver rules. */
export function isFacturaAFamily(
  invoiceClass: InvoiceClass,
): invoiceClass is "A" | "ALEY" {
  return invoiceClass === "A" || invoiceClass === "ALEY";
}

/**
 * Nota de crédito CbteTipo per class (§3.1: 3 = NC A, 53 = NC A con leyenda,
 * 8 = NC B, 13 = NC C). The NC must stay in its original's class chain
 * (obs 806: 3 → asoc 1, 53 → asoc 51, 8 → 6, 13 → 11).
 */
export const CREDIT_NOTE_TYPE_BY_CLASS: Record<InvoiceClass, number> = {
  A: 3,
  ALEY: 53,
  B: 8,
  C: 13,
};

/** Inverse of {@link VOUCHER_TYPE_BY_CLASS}; an NC keeps its original's class. */
export const INVOICE_CLASS_BY_VOUCHER_TYPE: Record<number, InvoiceClass> = {
  1: "A",
  6: "B",
  11: "C",
  51: "ALEY",
};

/** Inverse of {@link CREDIT_NOTE_TYPE_BY_CLASS}: the class an NC belongs to. */
export const INVOICE_CLASS_BY_CREDIT_NOTE_TYPE: Record<number, InvoiceClass> = {
  3: "A",
  8: "B",
  13: "C",
  53: "ALEY",
};

/** True for the CbteTipo of a nota de crédito (3, 8, 13 or 53). */
export function isCreditNoteType(voucherType: number): boolean {
  return voucherType in INVOICE_CLASS_BY_CREDIT_NOTE_TYPE;
}

/**
 * The class of any voucher the apps emit, factura or nota de crédito;
 * undefined for a CbteTipo they never emit.
 */
export function invoiceClassOfVoucherType(
  voucherType: number,
): InvoiceClass | undefined {
  return (
    INVOICE_CLASS_BY_VOUCHER_TYPE[voucherType] ??
    INVOICE_CLASS_BY_CREDIT_NOTE_TYPE[voucherType]
  );
}

const VOUCHER_LABELS: Record<number, string> = {
  1: "Factura A",
  2: "Nota de Débito A",
  3: "Nota de Crédito A",
  6: "Factura B",
  7: "Nota de Débito B",
  8: "Nota de Crédito B",
  11: "Factura C",
  12: "Nota de Débito C",
  13: "Nota de Crédito C",
  51: "Factura A (Operación sujeta a retención)",
  52: "Nota de Débito A (Operación sujeta a retención)",
  53: "Nota de Crédito A (Operación sujeta a retención)",
};

export function invoiceClassLabel(voucherType: number): string {
  return VOUCHER_LABELS[voucherType] ?? `Comprobante ${voucherType}`;
}

/**
 * A Monotributo issuer emits Factura C; a Responsable Inscripto (or sociedad)
 * emits B to final consumers and, to identified businesses, either A or —
 * when ARCA granted only the RG 5477 retention regime — A con leyenda.
 * The first class is the default.
 */
export function availableInvoiceClasses(
  condition: IssuerIvaCondition,
  facturaALeyenda = false,
): InvoiceClass[] {
  if (condition === "monotributo") return ["C"];
  return facturaALeyenda ? ["B", "ALEY"] : ["B", "A"];
}

/** CondicionIVAReceptorId values valid per class (§3.6; covers ClaseCmp A and ALEY). */
export const RECEPTOR_CONDITIONS_A = [
  { id: 1, label: "IVA Responsable Inscripto" },
  { id: 6, label: "Responsable Monotributo" },
  { id: 13, label: "Monotributista Social" },
  { id: 16, label: "Monotributo Trabajador Independiente Promovido" },
] as const;

/** 5 = Consumidor Final, the POS default for B and C tickets. */
export const CONSUMIDOR_FINAL = 5;

/**
 * IVA rates by AlicIva Id (§3.4), in basis points of the *net* amount
 * (21% = 2100). Catalog prices are final (IVA included); the net is derived.
 */
export const IVA_RATES: { id: number; basisPoints: number; label: string }[] = [
  { id: 5, basisPoints: 2100, label: "21%" },
  { id: 4, basisPoints: 1050, label: "10,5%" },
  { id: 6, basisPoints: 2700, label: "27%" },
  { id: 8, basisPoints: 500, label: "5%" },
  { id: 9, basisPoints: 250, label: "2,5%" },
  { id: 3, basisPoints: 0, label: "0%" },
];

/** Standard rate (21%), used when a product has no explicit rate. */
export const DEFAULT_IVA_RATE_ID = 5;

/** Whether `id` is an AlicIva id the apps understand (§3.4). */
export function isValidIvaRateId(id: number): boolean {
  return IVA_RATES.some((rate) => rate.id === id);
}

export function ivaRateLabel(id: number | undefined): string {
  const rate = IVA_RATES.find((r) => r.id === (id ?? DEFAULT_IVA_RATE_ID));
  return rate ? rate.label : "?";
}

/**
 * Unit price scaled to the reference unit of the pack's net content, half-
 * even to the cent: $50 for 500 g → $100/kg, $450 for 2250 ml → $200/L,
 * $1200 for 12 u → $100/u. Shelf labels show it so shoppers can compare pack
 * sizes; it never enters an invoice.
 */
export function pricePerReferenceUnitCents(
  unitPriceCents: number,
  content: NetContent,
): number {
  if (!isValidNetContent(content)) {
    throw new Error("El contenido debe ser una cantidad entera mayor a cero.");
  }
  const perReference = content.unit === "u" ? 1 : 1000;
  return divideHalfEven(unitPriceCents * perReference, content.quantity);
}

/**
 * The net (IVA-excluded) part of a gross amount: gross / (1 + rate), rounded
 * half-even like the service (§6). This is the one place the apps derive a
 * net from a final price, so a label's "sin IVA" and an invoice's BaseImp
 * always agree to the cent.
 */
export function netFromGrossCents(
  grossCents: number,
  ivaRateId: number | undefined,
): number {
  const id = ivaRateId ?? DEFAULT_IVA_RATE_ID;
  const rate = IVA_RATES.find((r) => r.id === id);
  if (!rate) throw new Error(`Alícuota de IVA desconocida: ${id}`);
  return divideHalfEven(grossCents * 10_000, 10_000 + rate.basisPoints);
}

export interface InvoiceLineAmounts extends DiscountableLine {
  /** AlicIva Id; defaults to {@link DEFAULT_IVA_RATE_ID}. */
  ivaRateId?: number;
}

/** One AlicIva entry, in cents (§2.1: totalize per alícuota, ids must not repeat). */
export interface IvaBucket {
  id: number;
  baseCents: number;
  importeCents: number;
}

/**
 * The IVA breakdown of a ticket, the same for every class: A/B send it to
 * WSFE as ImpNeto/ImpIVA/AlicIva, and every class prints it as the IVA
 * discriminated on the voucher. See {@link fecaeAmountFields} for what
 * actually travels to the service per class.
 */
export interface InvoiceAmounts {
  totalCents: number;
  /** The IVA-excluded net, derived from the gross total. */
  netCents: number;
  /** The IVA contained in the total (total − net). */
  ivaCents: number;
  /** One entry per rate (§2.1: totalize per alícuota, ids must not repeat). */
  buckets: IvaBucket[];
}

/**
 * Computes the amounts of a ticket: its total and its IVA breakdown.
 *
 * Prices are gross (IVA included). Discounts — the product's own and the
 * whole-ticket percentage — reduce each line's gross *before* the net is
 * derived, because WSFE only accepts non-negative amounts (§4.1): a discount
 * can never travel as a negative line. The discounted gross is grouped per
 * rate and each bucket's net is gross / (1 + rate) with half-even rounding;
 * the IVA is the exact remainder, so total = net + IVA holds to the cent and
 * each Importe differs from BaseImp × rate by at most half a cent — inside
 * the service's 0.01 tolerance (§6).
 *
 * The breakdown is computed for every class, Factura C included: a
 * Monotributista's voucher discriminates the IVA contained in its prices just
 * like A/B do. The class only decides what is sent to WSFE
 * ({@link fecaeAmountFields}).
 */
export function computeInvoiceAmounts(
  lines: readonly InvoiceLineAmounts[],
  globalDiscountPercent?: number,
): InvoiceAmounts {
  const lineTotals = finalLineTotalsCents(lines, globalDiscountPercent);
  const totalCents = lineTotals.reduce((sum, cents) => sum + cents, 0);

  const grossByRate = new Map<number, number>();
  lines.forEach((line, index) => {
    const id = line.ivaRateId ?? DEFAULT_IVA_RATE_ID;
    grossByRate.set(id, (grossByRate.get(id) ?? 0) + lineTotals[index]!);
  });

  const buckets: IvaBucket[] = [...grossByRate.entries()]
    // A fully discounted rate contributes nothing, and BaseImp must be > 0.
    .filter(([, grossCents]) => grossCents > 0)
    .map(([id, grossCents]) => {
      const baseCents = netFromGrossCents(grossCents, id);
      return { id, baseCents, importeCents: grossCents - baseCents };
    });

  const netCents = buckets.reduce((sum, b) => sum + b.baseCents, 0);
  const ivaCents = buckets.reduce((sum, b) => sum + b.importeCents, 0);
  return { totalCents, netCents, ivaCents, buckets };
}

/** The amount fields of a FECAEDetRequest (ImpTotal … ImpIVA plus the Iva array). */
export type FecaeAmountFields = Pick<
  FEDetRequest,
  "ImpTotal" | "ImpTotConc" | "ImpNeto" | "ImpOpEx" | "ImpTrib" | "ImpIVA" | "Iva"
>;

/**
 * Maps a ticket's amounts to the FECAESolicitar fields the class allows.
 *
 * A/B send the breakdown: ImpNeto/ImpIVA plus one AlicIva per rate. C must
 * send the whole total as ImpNeto with ImpIVA = 0 and no Iva array (§4.4,
 * rules 1438/1443) — the service rejects any IVA on a class-C voucher — so
 * its breakdown only lives on the printed ticket and in the history.
 * ImpTotConc, ImpOpEx and ImpTrib are always 0: the apps sell taxed goods only.
 */
export function fecaeAmountFields(
  amounts: InvoiceAmounts,
  invoiceClass: InvoiceClass,
): FecaeAmountFields {
  const fields: FecaeAmountFields = {
    ImpTotal: amounts.totalCents / 100,
    ImpTotConc: 0,
    ImpNeto: amounts.netCents / 100,
    ImpOpEx: 0,
    ImpTrib: 0,
    ImpIVA: amounts.ivaCents / 100,
  };
  if (invoiceClass === "C") {
    return { ...fields, ImpNeto: amounts.totalCents / 100, ImpIVA: 0 };
  }
  if (amounts.buckets.length > 0) {
    fields.Iva = {
      AlicIva: amounts.buckets.map((bucket) => ({
        Id: bucket.id,
        BaseImp: bucket.baseCents / 100,
        Importe: bucket.importeCents / 100,
      })),
    };
  }
  return fields;
}

/**
 * WSFE error 10000 groups the issuer validations (CUIT registered and active,
 * IVA condition, fiscal domicile, class-A authorization…); the message tells
 * them apart.
 */
export const ISSUER_VALIDATION_ERROR_CODE = 10000;

/** The 10000 variant that talks about (not) being authorized for class A. */
const CLASS_A_AUTHORIZATION_MESSAGE = /clase\s*a\b|autoriz|habilit/i;

/**
 * ARCA rejects with error 10000 when the CUIT is not yet authorized to emit
 * class-A vouchers (RG 1575: the issuer must file form F.856 / F.855 through
 * the "Regímenes de Facturación y Registración" portal service). It is a
 * purely administrative problem, so the apps explain it instead of leaving
 * the raw error alone. Returns the explanation when a class-A-family request
 * came back with a 10000 whose message is about class-A authorization, and
 * `undefined` for any other rejection — including the other issuer failures
 * that share code 10000.
 */
export function classAAuthorizationHint(
  invoiceClass: InvoiceClass | null | undefined,
  errors: readonly { code: number; msg?: string | undefined }[],
): string | undefined {
  if (!invoiceClass || !isFacturaAFamily(invoiceClass)) return undefined;
  const isClassAAuthorization = errors.some(
    (error) =>
      error.code === ISSUER_VALIDATION_ERROR_CODE &&
      CLASS_A_AUTHORIZATION_MESSAGE.test(error.msg ?? ""),
  );
  if (!isClassAAuthorization) return undefined;
  return "Tu CUIT todavía no está autorizado a emitir comprobantes clase A. La autorización se tramita en el servicio 'Regímenes de Facturación y Registración (REAR/RECE/RFI)' del portal de ARCA (formulario F.856 para personas jurídicas). Mientras tanto podés emitir Factura B.";
}

/* -------------------------------------------------------------------------
 * ARCA out of reach. The SDK reports a failed connection in English, with
 * the endpoint and the socket error ("SOAP operation FECompUltimoAutorizado
 * could not reach https://…: read ECONNRESET"); the apps show it in Spanish
 * and log the original.
 * ------------------------------------------------------------------------- */

/** Which of ARCA's web services an endpoint belongs to, as the message names it. */
function arcaServiceName(endpoint: string | undefined): string | undefined {
  if (!endpoint) return undefined;
  if (/\/wsfev1\//i.test(endpoint)) return "facturación electrónica";
  if (/logincms/i.test(endpoint)) return "autenticación";
  if (/padron/i.test(endpoint)) return "padrón";
  return undefined;
}

function hostOf(endpoint: string | undefined): string | undefined {
  if (!endpoint) return undefined;
  try {
    return new URL(endpoint).host;
  } catch {
    return undefined;
  }
}

/**
 * What to tell the user when ARCA could not be reached: which service and
 * host failed (ARCA's services go down one at a time, as on 2026-11-26 when
 * only servicios1.afip.gov.ar reset every connection) and that it is worth
 * trying again in a while.
 */
export function arcaUnreachableMessage(endpoint: string | undefined): string {
  const where = [arcaServiceName(endpoint), hostOf(endpoint)].filter(
    (part) => part !== undefined,
  );
  return (
    `ARCA no responde${where.length > 0 ? ` (${where.join(", ")})` : ""}. ` +
    "Suele ser una caída momentánea de ARCA: probá de nuevo en unos minutos."
  );
}

/**
 * Whether an SDK error is one an app's own message is written over, which
 * then says all the user needs: ARCA's answer never arriving, or the
 * emission's claim held by another request (see underEmissionClaim).
 */
function explainedAbove(error: unknown): boolean {
  return (
    unreachableArcaError(error) !== undefined ||
    error instanceof ArcaAmbiguousEmissionError ||
    error instanceof ArcaEmissionPendingError
  );
}

/**
 * An error as a server function hands it to the page: ARCA out of reach
 * reads as `arcaUnreachableMessage`, and a message the app wrote over a
 * network failure or a busy claim (such as the "no se pudo confirmar si
 * ARCA autorizó…" of an emission left unanswered) stands alone, without the
 * SDK's English underneath. Anything else keeps its whole cause chain (see
 * describeErrorChain), as before.
 */
export function describeErrorForUser(error: unknown): string {
  const unreachable = unreachableArcaError(error);
  if (unreachable) return arcaUnreachableMessage(unreachable.endpoint);
  if (error instanceof ArcaAmbiguousEmissionError) {
    return "No se pudo confirmar si ARCA autorizó el comprobante: su respuesta no llegó.";
  }
  return describeErrorChain(error, { stopAt: explainedAbove });
}

/** Only a service authorization fault calls for linking the padrón service. */
export function describePadronErrorForUser(error: unknown): string {
  if (!(error instanceof ArcaAuthError) || unreachableArcaError(error)) {
    return describeErrorForUser(error);
  }

  const fault = error.cause;
  if (
    fault instanceof ArcaSoapFaultError &&
    (fault.faultCode
      ? /(?:^|:)coe\.notAuthorized$/.test(fault.faultCode)
      : (fault.faultString ?? fault.message) === "Computador no autorizado a acceder al servicio")
  ) {
    return (
      "Falta autorizar tu certificado. " +
      "En el Administrador de Relaciones de Clave Fiscal de ARCA, " +
      "vinculalo a «Consulta a Padrón — Constancia de Inscripción» y volvé a intentar."
    );
  }
  return "No se pudo iniciar sesión en ARCA. Revisá el certificado y la clave privada y volvé a intentar.";
}

/* -------------------------------------------------------------------------
 * Receptor resolution.
 * ------------------------------------------------------------------------- */

/** DocTipo 99 = "Sin identificar" (consumidor final without a document). */
export const DOC_TIPO_OTRO = 99;
/** DocTipo 80 = CUIT (docs §3.3). */
export const DOC_TIPO_CUIT = 80;
/** DocTipo 96 = DNI (docs §3.3). */
export const DOC_TIPO_DNI = 96;

/**
 * The receiver's document as shown to people ("CUIT 20-12345678-9",
 * "DNI 12345678"), or undefined for an unidentified consumidor final —
 * the same line on the printed ticket and in the history.
 */
export function receptorDocLabel(
  docTipo: number | undefined,
  docNro: number | undefined,
): string | undefined {
  if (!docNro) return undefined;
  switch (docTipo) {
    case DOC_TIPO_CUIT:
      return `CUIT ${formatCuit(docNro)}`;
    case DOC_TIPO_DNI:
      return `DNI ${docNro}`;
    default:
      return `Doc. ${docNro}`;
  }
}

/** The class-dependent receiver fields of a create-invoice request. */
export interface ReceptorInput {
  invoiceClass: InvoiceClass;
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit?: string | undefined;
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId?: number | undefined;
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc?: string | undefined;
}

export interface Receptor {
  docTipo: number;
  docNro: number;
  condicionIVAId: number;
}

/**
 * Resolves the receiver per class (docs §4.3): the A family (A/ALEY) requires
 * an identified CUIT (DocTipo 80, valid range, not the issuer) with an
 * A-compatible IVA condition; B defaults to consumidor final but accepts a
 * DNI/CUIT; C stays consumidor final sin identificar.
 */
export function resolveReceptor(
  data: ReceptorInput,
  issuerCuit: number,
): Receptor {
  if (isFacturaAFamily(data.invoiceClass)) {
    if (!data.receptorCuit) {
      throw new Error("La Factura A requiere el CUIT del receptor.");
    }
    const docNro = normalizeCuit(data.receptorCuit);
    if (docNro < 20_000_000_000 || docNro > 60_000_000_000) {
      throw new Error("El CUIT del receptor está fuera del rango válido.");
    }
    if (docNro === issuerCuit) {
      throw new Error("El receptor no puede ser el mismo emisor.");
    }
    const condicionIVAId = data.receptorCondicionIVAId ?? 1;
    if (!RECEPTOR_CONDITIONS_A.some((c) => c.id === condicionIVAId)) {
      throw new Error(
        "Condición de IVA del receptor inválida para Factura A.",
      );
    }
    return { docTipo: DOC_TIPO_CUIT, docNro, condicionIVAId };
  }

  if (data.invoiceClass === "B" && data.receptorDoc) {
    const digits = data.receptorDoc.replaceAll(/\D/g, "");
    if (digits.length === 11) {
      return {
        docTipo: DOC_TIPO_CUIT,
        docNro: normalizeCuit(digits),
        condicionIVAId: CONSUMIDOR_FINAL,
      };
    }
    if (digits.length >= 6 && digits.length <= 9) {
      return {
        docTipo: DOC_TIPO_DNI,
        docNro: Number(digits),
        condicionIVAId: CONSUMIDOR_FINAL,
      };
    }
    throw new Error(
      "Documento del receptor inválido: se espera un DNI (6 a 9 dígitos) o un CUIT (11 dígitos).",
    );
  }

  return {
    docTipo: DOC_TIPO_OTRO,
    docNro: 0,
    condicionIVAId: CONSUMIDOR_FINAL,
  };
}

/* -------------------------------------------------------------------------
 * Payment methods. ARCA never sees how a ticket was paid; the register
 * records it so the reports can split the day by cash, cards and transfers
 * (and so a cash-count at closing time has a figure to match against).
 * ------------------------------------------------------------------------- */

export const PAYMENT_METHODS = [
  "cash",
  "debit",
  "credit",
  "transfer",
  "other",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Efectivo",
  debit: "Débito",
  credit: "Crédito",
  transfer: "Transferencia / QR",
  other: "Otro",
};

/** The Spanish label of a payment method; "Sin registrar" for a ticket recorded without one. */
export function paymentMethodLabel(method: PaymentMethod | undefined): string {
  return method === undefined ? "Sin registrar" : PAYMENT_METHOD_LABELS[method];
}

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return (PAYMENT_METHODS as readonly unknown[]).includes(value);
}

/* -------------------------------------------------------------------------
 * Returns. A customer brings back some or all of what a ticket sold: the
 * shop gives the money back and, when the goods are fit for sale, puts them
 * back on the shelf. An invoiced ticket is credited with a nota de crédito
 * that references it (CbtesAsoc); a ticket without invoice gets a
 * non-fiscal devolución. Either way the return is a row of its own that
 * points at the ticket it gives back, line by line, so a ticket can be
 * returned in several visits and never past what it sold.
 * ------------------------------------------------------------------------- */

/** A stored ticket line, as far as a return cares (see the apps' invoice items). */
export interface ReturnableLine {
  quantity: number;
  unitPriceCents: number;
  /** What the line actually charged; absent → list price. */
  totalCents?: number;
}

/** A line of a recorded return: which line of the ticket it gives back, and how many units. */
export interface ReturnedLine {
  /** 0-based index of the line on the returned ticket. */
  originalLine?: number;
  quantity: number;
}

/** What the cashier asks to take back: units per line of the ticket. */
export interface ReturnRequestLine {
  /** 0-based index of the line on the ticket. */
  line: number;
  quantity: number;
}

/** A priced line of a return, ready to be recorded. */
export interface PricedReturnLine extends ReturnRequestLine {
  /** The money given back for these units. */
  refundCents: number;
}

/**
 * A stored ticket line with its identity, as the apps record it on an
 * invoice or a sale (a subset of their item validator).
 */
export interface ReturnableItem extends ReturnableLine {
  barcode: string;
  custom?: boolean | undefined;
  productBarcode?: string | undefined;
  name: string;
  ivaRateId?: number | undefined;
  /** What one unit cost the business when it was sold, where the app records it. */
  unitCostCents?: number | undefined;
}

/** A line of a recorded return, in the shape the apps store ticket lines. */
export interface ReturnedItem extends ReturnableItem {
  /** The money given back for these units. */
  totalCents: number;
  /** The line on the returned ticket these units come from. */
  originalLine: number;
}

/**
 * The lines of a return as they are stored: the identity of each returned
 * line (code, name, unit price, IVA rate, and what a unit cost when it was
 * sold), the units given back, the
 * refund as the line's total and the line on the ticket it came from. The
 * pricing rules of the sale (discount, promotion, global-discount opt-out)
 * are left out on purpose: the refund is a share of what was charged, not
 * a rule applied again.
 */
export function returnedItems(
  items: readonly ReturnableItem[],
  priced: readonly PricedReturnLine[],
): ReturnedItem[] {
  return priced.map((entry) => {
    const item = items[entry.line];
    if (!item) {
      throw new Error("La devolución apunta a una línea que el ticket no tiene.");
    }
    return {
      barcode: item.barcode,
      custom: item.custom,
      productBarcode: item.productBarcode,
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: entry.quantity,
      ivaRateId: item.ivaRateId,
      unitCostCents: item.unitCostCents,
      totalCents: entry.refundCents,
      originalLine: entry.line,
    };
  });
}

/**
 * How many units of each line of a ticket its previous returns already gave
 * back, by line index. A returned line without `originalLine` (there are
 * none today; the field exists from the first return) is ignored.
 */
export function returnedQuantities(
  lineCount: number,
  returns: readonly { items: readonly ReturnedLine[] }[],
): number[] {
  const returned = Array.from({ length: lineCount }, () => 0);
  for (const previous of returns) {
    for (const item of previous.items) {
      if (item.originalLine === undefined) continue;
      if (item.originalLine < 0 || item.originalLine >= lineCount) continue;
      returned[item.originalLine]! += item.quantity;
    }
  }
  return returned;
}

/**
 * What giving back `quantity` more units of a line refunds, once `returned`
 * of its units were refunded before. The refund is the line's charged total
 * shared out per unit, but cumulatively — the share of `returned + quantity`
 * units minus the share of `returned` — so the roundings of several partial
 * returns never drift: returning a line in any number of visits refunds
 * exactly what it charged, and no unit is worth a cent more or less than
 * the ones returned before it would make it.
 */
export function refundCents(
  line: ReturnableLine,
  returned: number,
  quantity: number,
): number {
  const charged = line.totalCents ?? listLineTotalCents(line);
  const share = (units: number) =>
    divideHalfEven(charged * units, line.quantity);
  return share(returned + quantity) - share(returned);
}

/**
 * Validates a return request against the ticket's lines and what was already
 * returned, and prices it. Throws (in the register's words) on a line that
 * does not exist, a repeated line, a non-positive count, or more units than
 * the line still has to give back; an empty request is refused too.
 */
export function priceReturn(
  lines: readonly ReturnableLine[],
  returned: readonly number[],
  request: readonly ReturnRequestLine[],
): { lines: PricedReturnLine[]; totalCents: number } {
  if (request.length === 0) {
    throw new Error("Elegí al menos un producto para devolver.");
  }
  const seen = new Set<number>();
  const priced = request.map((entry): PricedReturnLine => {
    const line = lines[entry.line];
    if (!Number.isInteger(entry.line) || !line) {
      throw new Error("La devolución apunta a una línea que el ticket no tiene.");
    }
    if (seen.has(entry.line)) {
      throw new Error("La devolución repite una línea del ticket.");
    }
    seen.add(entry.line);
    if (!Number.isInteger(entry.quantity) || entry.quantity <= 0) {
      throw new Error("La cantidad a devolver debe ser un entero positivo.");
    }
    const already = returned[entry.line] ?? 0;
    const remaining = line.quantity - already;
    if (entry.quantity > remaining) {
      throw new Error(
        remaining <= 0
          ? "Esa línea ya se devolvió por completo."
          : `Solo quedan ${remaining} unidad(es) por devolver en esa línea.`,
      );
    }
    return {
      line: entry.line,
      quantity: entry.quantity,
      refundCents: refundCents(line, already, entry.quantity),
    };
  });
  const totalCents = priced.reduce((sum, entry) => sum + entry.refundCents, 0);
  if (totalCents <= 0) {
    throw new Error("La devolución no tiene importe a reintegrar.");
  }
  return { lines: priced, totalCents };
}

/** One recorded voucher, as far as telling whose it is goes. */
export interface RecordedVoucher {
  status: string;
  environment: string;
  cuit: number;
  pointOfSale: number;
  voucherType: number;
  voucherNumber: number;
  operationId?: string | undefined;
}

/**
 * Whether `row` is the approved record of `voucher` for an operation other
 * than `operationId`. Numbers restart per issuer, environment, point of sale
 * and type, so all of them count. A retry asks before taking a voucher it
 * found at ARCA for its own: ARCA only tells the receiver and the total, and
 * a sale of the same amount emitted meanwhile took that number.
 */
export function recordsVoucherOfAnotherOperation(
  row: RecordedVoucher,
  voucher: Omit<RecordedVoucher, "status" | "operationId">,
  operationId: string,
): boolean {
  return (
    row.status === "approved" &&
    row.environment === voucher.environment &&
    row.cuit === voucher.cuit &&
    row.pointOfSale === voucher.pointOfSale &&
    row.voucherType === voucher.voucherType &&
    row.voucherNumber === voucher.voucherNumber &&
    row.operationId !== operationId
  );
}
