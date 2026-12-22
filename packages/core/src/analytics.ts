/**
 * Sales analytics shared by the point-of-sale apps: how a recorded ticket
 * folds into the per-day and per-product rollups, and how the reports read
 * those rollups back.
 *
 * Browser-safe and Convex-safe by design: this module backs the
 * `@arca-sdk/core/analytics` subpath export and must never import Node-only
 * modules.
 *
 * Why rollups at all: a Convex function may read at most a few thousand
 * documents, so a "top products this month" that scanned the raw tickets
 * would stop working after the first busy month. Every ticket therefore
 * increments one daily totals row plus one product row per day and per
 * month, in the same transaction that records it; a report reads a handful
 * of small rows instead of thousands of tickets. The raw tickets stay the
 * source of truth: a rollup can always be rebuilt from them.
 */

import {
  hourAtOffset,
  isoDateAtOffset,
  isoDatesBetween,
  monthDayRange,
  monthOf,
  shiftIsoDate,
  weekdayOf,
} from "./format";
import { listLineTotalCents, type PaymentMethod } from "./invoice";

/** A ticket line as the apps store it on an invoice or a sale. */
export interface SaleLine {
  /** The scanned code; empty for a line typed by hand. */
  barcode: string;
  /** True for a line typed by hand (no catalog product behind it). */
  custom?: boolean;
  /** For a scale label, the catalog article the line came from. */
  productBarcode?: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  /** What the line charged after every discount; absent → list price. */
  totalCents?: number;
  /**
   * What one unit of the line cost the business when it was sold, the
   * counterpart of `unitPriceCents`; absent → not known (the product had no
   * cost loaded, the line was typed by hand, or the row predates the field).
   */
  unitCostCents?: number | undefined;
}

/** What a line actually charged (rows recorded before discounts have no totalCents). */
export function chargedLineCents(line: SaleLine): number {
  return line.totalCents ?? listLineTotalCents(line);
}

/** What the units of a line cost the business, or undefined when it was not known. */
export function lineCostCents(line: SaleLine): number | undefined {
  return line.unitCostCents === undefined
    ? undefined
    : line.unitCostCents * line.quantity;
}

/**
 * The two numbers profit is read from, wherever sales add up (a ticket, a
 * day, a product's period). A business loads its costs little by little,
 * so only the lines sold with a known cost count: `costCents` is what they
 * cost and `costedRevenueCents` what those same lines charged. The profit
 * is their difference, and comparing `costedRevenueCents` with the whole
 * revenue says how much of the sales it speaks for (see {@link profitOf}).
 */
export interface CostTotals {
  costCents: number;
  costedRevenueCents: number;
}

/**
 * The cost totals of some lines. `goodsLost` is for a return whose goods
 * did not go back on the shelf (see {@link RollupOptions}): the lines
 * still count as costed, at no cost.
 */
function costTotalsOf(lines: SaleLine[], goodsLost = false): CostTotals {
  let costCents = 0;
  let costedRevenueCents = 0;
  for (const line of lines) {
    const cost = lineCostCents(line);
    if (cost === undefined) continue;
    costCents += goodsLost ? 0 : cost;
    costedRevenueCents += chargedLineCents(line);
  }
  return { costCents, costedRevenueCents };
}

/**
 * The key a line's sales accumulate under: the catalog article for a
 * product (a scale label counts toward its article), or the description
 * for a hand-typed line, so "Almacen" typed through a department key ranks
 * as one row instead of scattering across tickets.
 */
export function productSalesKey(line: SaleLine): string {
  if (line.custom) return `custom:${line.name.trim().toLowerCase()}`;
  return line.productBarcode ?? line.barcode;
}

/** The catalog barcode behind a key, or undefined for a hand-typed line. */
export function barcodeOfKey(key: string): string | undefined {
  return key.startsWith("custom:") ? undefined : key;
}

/** One product's share of a ticket (or of a period, once rollups add up). */
export interface ProductBucket extends CostTotals {
  key: string;
  /** Catalog barcode; absent for a hand-typed line. */
  barcode?: string | undefined;
  name: string;
  units: number;
  revenueCents: number;
}

/**
 * Merges a ticket's lines by product: two scans of the same code are one
 * bucket. `goodsLost` as in {@link RollupOptions}.
 */
export function bucketLines(lines: SaleLine[], goodsLost = false): ProductBucket[] {
  const buckets = new Map<string, ProductBucket>();
  for (const line of lines) {
    const key = productSalesKey(line);
    const cost = costTotalsOf([line], goodsLost);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.units += line.quantity;
      bucket.revenueCents += chargedLineCents(line);
      bucket.costCents += cost.costCents;
      bucket.costedRevenueCents += cost.costedRevenueCents;
    } else {
      buckets.set(key, {
        key,
        barcode: barcodeOfKey(key),
        name: line.name,
        units: line.quantity,
        revenueCents: chargedLineCents(line),
        ...cost,
      });
    }
  }
  return [...buckets.values()];
}

/** A recorded ticket, as far as the rollups care. */
export interface RollupTicket {
  /** Emission timestamp (ms). */
  createdAt: number;
  /** The register's timezone offset (see localUtcOffsetMinutes) — picks the day and hour. */
  utcOffsetMinutes: number;
  items: SaleLine[];
  /** What the customer paid, in integer cents. */
  totalCents: number;
  /** Whether the ticket is an approved ARCA invoice (vs. a non-invoiced sale). */
  invoiced: boolean;
  paymentMethod?: PaymentMethod | undefined;
}

/** What one ticket adds to the rollups (or subtracts, with `sign` = -1). */
export interface RollupDelta extends CostTotals {
  day: string;
  month: string;
  hour: number;
  tickets: number;
  revenueCents: number;
  invoicedCents: number;
  salesCents: number;
  /** List price minus what was charged: the cost of every discount on the ticket. */
  discountCents: number;
  units: number;
  paymentMethod?: PaymentMethod | undefined;
  products: ProductBucket[];
}

/** How a ticket folds into the rollups besides its sign. */
export interface RollupOptions {
  /**
   * Whether the ticket counts as one in the ticket tallies (default true).
   * A return is folded in with `sign` = -1 and `countTicket: false`: it
   * takes its money and units back out, but the ticket it came from was
   * still a sale and stays counted, so the ticket count and the average
   * ticket keep meaning "sales made".
   */
  countTicket?: boolean;
  /**
   * True for a return whose goods did not go back on the shelf (default
   * false). Its refund still leaves the sales, but what the goods cost
   * stays spent: the business gave the money back and has nothing to sell
   * again, so the whole refund comes out of the profit.
   */
  goodsLost?: boolean;
}

/**
 * Folds a ticket into the numbers the rollups keep. `sign` = -1 takes money
 * and units back out (a nota de crédito, a devolución), so every counter is
 * a signed delta and the rollup rows never need rewriting.
 */
export function rollupDelta(
  ticket: RollupTicket,
  sign: 1 | -1 = 1,
  { countTicket = true, goodsLost = false }: RollupOptions = {},
): RollupDelta {
  const listCents = ticket.items.reduce(
    (sum, line) => sum + listLineTotalCents(line),
    0,
  );
  const units = ticket.items.reduce((sum, line) => sum + line.quantity, 0);
  const cost = costTotalsOf(ticket.items, goodsLost);
  const products = bucketLines(ticket.items, goodsLost).map((bucket) => ({
    ...bucket,
    units: sign * bucket.units,
    revenueCents: sign * bucket.revenueCents,
    // `|| 0`: a lost return's cost is zero, and negating it would store -0.
    costCents: sign * bucket.costCents || 0,
    costedRevenueCents: sign * bucket.costedRevenueCents || 0,
  }));
  return {
    day: isoDateAtOffset(ticket.createdAt, ticket.utcOffsetMinutes),
    month: monthOf(isoDateAtOffset(ticket.createdAt, ticket.utcOffsetMinutes)),
    hour: hourAtOffset(ticket.createdAt, ticket.utcOffsetMinutes),
    tickets: countTicket ? sign : 0,
    revenueCents: sign * ticket.totalCents,
    invoicedCents: ticket.invoiced ? sign * ticket.totalCents : 0,
    salesCents: ticket.invoiced ? 0 : sign * ticket.totalCents,
    discountCents: sign * Math.max(listCents - ticket.totalCents, 0),
    units: sign * units,
    costCents: sign * cost.costCents || 0,
    costedRevenueCents: sign * cost.costedRevenueCents || 0,
    paymentMethod: ticket.paymentMethod,
    products,
  };
}

/* -------------------------------------------------------------------------
 * Reading the rollups back.
 * ------------------------------------------------------------------------- */

/** Tickets and money in one slot (an hour, a payment method). */
export interface Slot {
  tickets: number;
  cents: number;
}

/** A payment method's slot, as the daily row stores it. */
export interface PaymentSlot extends Slot {
  method: PaymentMethod;
}

/** One register day, as the daily rollup stores it. */
export interface DailyTotals {
  day: string;
  tickets: number;
  revenueCents: number;
  invoicedCents: number;
  salesCents: number;
  discountCents: number;
  units: number;
  /** See {@link CostTotals}; absent on a row no costed line ever reached. */
  costCents?: number | undefined;
  costedRevenueCents?: number | undefined;
  /** 24 slots, one per hour of the register's day. */
  hours: Slot[];
  payments: PaymentSlot[];
}

/** An empty 24-hour histogram. */
export function emptyHours(): Slot[] {
  return Array.from({ length: 24 }, () => ({ tickets: 0, cents: 0 }));
}

/** The headline numbers of a period, added up from its daily rows. */
export interface PeriodSummary extends CostTotals {
  tickets: number;
  revenueCents: number;
  invoicedCents: number;
  salesCents: number;
  discountCents: number;
  units: number;
  /** revenue / tickets, 0 without tickets. */
  averageTicketCents: number;
  /** Revenue per day with at least one ticket, 0 without sales. */
  averageDailySalesCents: number;
  /** units / tickets, 0 without tickets. */
  unitsPerTicket: number;
  hours: Slot[];
  /** Monday = 0 … Sunday = 6. */
  weekdays: Slot[];
  payments: PaymentSlot[];
}

/** Adds up the daily rows of a period (any order, gaps allowed). */
export function summarizeDays(days: DailyTotals[]): PeriodSummary {
  const hours = emptyHours();
  const weekdays: Slot[] = Array.from({ length: 7 }, () => ({ tickets: 0, cents: 0 }));
  const payments = new Map<PaymentMethod, PaymentSlot>();
  let daysWithSales = 0;
  let tickets = 0;
  let revenueCents = 0;
  let invoicedCents = 0;
  let salesCents = 0;
  let discountCents = 0;
  let units = 0;
  let costCents = 0;
  let costedRevenueCents = 0;
  for (const day of days) {
    if (day.tickets > 0) daysWithSales++;
    tickets += day.tickets;
    revenueCents += day.revenueCents;
    invoicedCents += day.invoicedCents;
    salesCents += day.salesCents;
    discountCents += day.discountCents;
    units += day.units;
    costCents += day.costCents ?? 0;
    costedRevenueCents += day.costedRevenueCents ?? 0;
    day.hours.forEach((slot, hour) => {
      const target = hours[hour];
      if (!target) return;
      target.tickets += slot.tickets;
      target.cents += slot.cents;
    });
    const weekday = weekdays[weekdayOf(day.day)]!;
    weekday.tickets += day.tickets;
    weekday.cents += day.revenueCents;
    for (const slot of day.payments) {
      const target = payments.get(slot.method);
      if (target) {
        target.tickets += slot.tickets;
        target.cents += slot.cents;
      } else {
        payments.set(slot.method, { ...slot });
      }
    }
  }
  return {
    tickets,
    revenueCents,
    invoicedCents,
    salesCents,
    discountCents,
    units,
    costCents,
    costedRevenueCents,
    averageTicketCents: tickets > 0 ? Math.round(revenueCents / tickets) : 0,
    averageDailySalesCents: daysWithSales > 0 ? Math.round(revenueCents / daysWithSales) || 0 : 0,
    unitsPerTicket: tickets > 0 ? units / tickets : 0,
    hours,
    weekdays,
    payments: [...payments.values()].sort((a, b) => b.cents - a.cents),
  };
}

/** What some sales left, as far as their cost was known. */
export interface Profit {
  /** What the lines sold with a known cost charged, minus what they cost. */
  profitCents: number;
  /**
   * The share of those lines' revenue that is profit, in percent (bought at
   * $ 60 and sold at $ 100 is 40); undefined when they charged nothing.
   */
  marginPercent: number | undefined;
  /**
   * How much of the whole revenue those lines are: 1 when all of it came
   * from lines with a cost, a share under 1 when part of the sales had
   * none (the profit says nothing about them). Undefined when part had
   * none and no share says how much: returns took the revenue to zero or
   * below, or outweighed the sales among the lines of either kind.
   */
  coverage: number | undefined;
}

function coverageOf(
  revenueCents: number,
  costedRevenueCents: number,
): number | undefined {
  if (costedRevenueCents === revenueCents) return 1;
  if (revenueCents <= 0) return undefined;
  const share = costedRevenueCents / revenueCents;
  return share >= 0 && share < 1 ? share : undefined;
}

/**
 * The profit of some sales (a period, a product in it), or undefined when
 * none of them had a cost and there is nothing to say.
 */
export function profitOf(totals: {
  revenueCents: number;
  costCents?: number | undefined;
  costedRevenueCents?: number | undefined;
}): Profit | undefined {
  const costCents = totals.costCents ?? 0;
  const costedRevenueCents = totals.costedRevenueCents ?? 0;
  if (costCents === 0 && costedRevenueCents === 0) return undefined;
  const profitCents = costedRevenueCents - costCents;
  return {
    profitCents,
    marginPercent:
      costedRevenueCents > 0 ? (100 * profitCents) / costedRevenueCents : undefined,
    coverage: coverageOf(totals.revenueCents, costedRevenueCents),
  };
}

/**
 * Splits an inclusive day range into the rollup periods that cover it with
 * the fewest rows: whole calendar months as `YYYY-MM` keys, the leftover
 * days at either end as `YYYY-MM-DD` keys. A report asks one product query
 * per key and merges the answers, so a year is at most 12 + 60 queries
 * instead of 365.
 */
export function periodKeysForRange(fromDay: string, toDay: string): string[] {
  if (fromDay > toDay) return [];
  const keys: string[] = [];
  let cursor = fromDay;
  while (cursor <= toDay) {
    const month = monthOf(cursor);
    const { first, last } = monthDayRange(month);
    if (cursor === first && last <= toDay) {
      keys.push(month);
      cursor = shiftIsoDate(last, 1);
    } else {
      keys.push(cursor);
      cursor = shiftIsoDate(cursor, 1);
    }
  }
  return keys;
}

/** The period of the same length that ends the day before `fromDay`. */
export function previousRange(
  fromDay: string,
  toDay: string,
): { fromDay: string; toDay: string } {
  const length = isoDatesBetween(fromDay, toDay).length;
  const prevTo = shiftIsoDate(fromDay, -1);
  return { fromDay: shiftIsoDate(prevTo, -(length - 1)), toDay: prevTo };
}

/** A product's rollup row for one period, as stored. */
export interface ProductSalesRow {
  key: string;
  barcode?: string | undefined;
  name: string;
  units: number;
  revenueCents: number;
  tickets: number;
  /** See {@link CostTotals}; absent on a row no costed line ever reached. */
  costCents?: number | undefined;
  costedRevenueCents?: number | undefined;
}

/** A product's place in the ranking of a period. */
export interface RankedProduct extends ProductSalesRow {
  /** Share of the period's product revenue, 0–1. */
  revenueShare: number;
  /** Always present once the periods are merged; zero without costed sales. */
  costCents: number;
  costedRevenueCents: number;
}

/** What a ranking sorts by: money charged, units, or profit. */
export type RankingOrder = "revenue" | "units" | "profit";

/**
 * Merges the product rows of every period a range spans and ranks them.
 * The name shown is the most recent one recorded, so a renamed product
 * keeps a single row under its current name. By profit, the products sold
 * without a known cost close the list, in revenue order.
 */
export function rankProducts(
  rows: ProductSalesRow[],
  by: RankingOrder = "revenue",
): RankedProduct[] {
  const merged = new Map<string, ProductSalesRow & CostTotals>();
  for (const row of rows) {
    const costCents = row.costCents ?? 0;
    const costedRevenueCents = row.costedRevenueCents ?? 0;
    const target = merged.get(row.key);
    if (target) {
      target.units += row.units;
      target.revenueCents += row.revenueCents;
      target.tickets += row.tickets;
      target.costCents += costCents;
      target.costedRevenueCents += costedRevenueCents;
      target.name = row.name;
    } else {
      merged.set(row.key, { ...row, costCents, costedRevenueCents });
    }
  }
  const byRevenue = (a: ProductSalesRow, b: ProductSalesRow) =>
    b.revenueCents - a.revenueCents || b.units - a.units;
  const byProfit = (a: ProductSalesRow, b: ProductSalesRow) => {
    const profitA = profitOf(a)?.profitCents;
    const profitB = profitOf(b)?.profitCents;
    if (profitA === undefined || profitB === undefined) {
      return (
        Number(profitA === undefined) - Number(profitB === undefined) ||
        byRevenue(a, b)
      );
    }
    return profitB - profitA || byRevenue(a, b);
  };
  const total = [...merged.values()].reduce(
    (sum, row) => sum + Math.max(row.revenueCents, 0),
    0,
  );
  return [...merged.values()]
    // A product whose units all came back still shows when it left a cost
    // behind: goods returned damaged are a loss the ranking must not hide.
    .filter(
      (row) =>
        row.units !== 0 ||
        row.revenueCents !== 0 ||
        row.costCents !== 0 ||
        row.costedRevenueCents !== 0,
    )
    .map((row) => ({
      ...row,
      revenueShare: total > 0 ? Math.max(row.revenueCents, 0) / total : 0,
    }))
    .sort((a, b) =>
      by === "revenue"
        ? byRevenue(a, b)
        : by === "profit"
          ? byProfit(a, b)
          : b.units - a.units || b.revenueCents - a.revenueCents,
    );
}

/**
 * Days of stock left at the period's selling pace, or undefined when the
 * product did not sell in the period (no pace to divide by).
 */
export function daysOfCover(
  stockQuantity: number,
  unitsSold: number,
  daysInPeriod: number,
): number | undefined {
  if (unitsSold <= 0 || daysInPeriod <= 0) return undefined;
  return Math.max(stockQuantity, 0) / (unitsSold / daysInPeriod);
}
