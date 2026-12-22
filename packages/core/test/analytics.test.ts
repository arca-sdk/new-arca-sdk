import { describe, expect, it } from "vitest";
import {
  bucketLines,
  daysOfCover,
  emptyHours,
  periodKeysForRange,
  previousRange,
  productSalesKey,
  profitOf,
  rankProducts,
  rollupDelta,
  summarizeDays,
  type DailyTotals,
  type SaleLine,
} from "../src/analytics";

const cocaCola: SaleLine = {
  barcode: "7790895000997",
  name: "Coca Cola 1.5L",
  unitPriceCents: 250_000,
  quantity: 2,
  totalCents: 500_000,
};
const scaleLabel: SaleLine = {
  barcode: "2002091500",
  productBarcode: "200209",
  name: "Queso cremoso",
  unitPriceCents: 150_000,
  quantity: 1,
  totalCents: 150_000,
};
const almacen: SaleLine = {
  barcode: "",
  custom: true,
  name: "Almacen",
  unitPriceCents: 100_000,
  quantity: 1,
};

describe("bucketLines", () => {
  it("keys scale labels by their article and hand-typed lines by description", () => {
    expect(productSalesKey(cocaCola)).toBe("7790895000997");
    expect(productSalesKey(scaleLabel)).toBe("200209");
    expect(productSalesKey(almacen)).toBe("custom:almacen");
    expect(productSalesKey({ ...almacen, name: " ALMACEN " })).toBe("custom:almacen");
  });

  it("merges repeated products and uses the list price when no total was recorded", () => {
    const buckets = bucketLines([cocaCola, scaleLabel, { ...cocaCola, quantity: 1, totalCents: 200_000 }, almacen]);
    expect(buckets).toEqual([
      { key: "7790895000997", barcode: "7790895000997", name: "Coca Cola 1.5L", units: 3, revenueCents: 700_000, costCents: 0, costedRevenueCents: 0 },
      { key: "200209", barcode: "200209", name: "Queso cremoso", units: 1, revenueCents: 150_000, costCents: 0, costedRevenueCents: 0 },
      { key: "custom:almacen", barcode: undefined, name: "Almacen", units: 1, revenueCents: 100_000, costCents: 0, costedRevenueCents: 0 },
    ]);
  });

  it("adds up the cost of the lines that have one, and what those lines charged", () => {
    const [bucket] = bucketLines([
      { ...cocaCola, unitCostCents: 150_000 },
      // Sold before the cost was loaded: its money stays out of the costed revenue.
      { ...cocaCola, quantity: 1, totalCents: 200_000 },
    ]);
    expect(bucket).toMatchObject({
      units: 3,
      revenueCents: 700_000,
      costCents: 300_000,
      costedRevenueCents: 500_000,
    });
  });
});

describe("rollupDelta", () => {
  const ticket = {
    createdAt: Date.UTC(2026, 8, 14, 1, 30), // 13/09 22:30 in Buenos Aires
    utcOffsetMinutes: -180,
    items: [cocaCola, { ...almacen, totalCents: 90_000 }],
    totalCents: 590_000,
    invoiced: true,
    paymentMethod: "cash" as const,
  };

  it("keys the ticket by the register's day and hour and counts every discount", () => {
    const delta = rollupDelta(ticket);
    expect(delta.day).toBe("2026-09-13");
    expect(delta.month).toBe("2026-09");
    expect(delta.hour).toBe(22);
    expect(delta.tickets).toBe(1);
    expect(delta.revenueCents).toBe(590_000);
    expect(delta.invoicedCents).toBe(590_000);
    expect(delta.salesCents).toBe(0);
    expect(delta.discountCents).toBe(10_000);
    expect(delta.units).toBe(3);
    expect(delta.paymentMethod).toBe("cash");
    expect(delta.products.map((p) => [p.key, p.units, p.revenueCents])).toEqual([
      ["7790895000997", 2, 500_000],
      ["custom:almacen", 1, 90_000],
    ]);
  });

  it("negates everything to undo a ticket", () => {
    const delta = rollupDelta({ ...ticket, invoiced: false }, -1);
    expect(delta.tickets).toBe(-1);
    expect(delta.revenueCents).toBe(-590_000);
    expect(delta.invoicedCents).toBe(0);
    expect(delta.salesCents).toBe(-590_000);
    expect(delta.discountCents).toBe(-10_000);
    expect(delta.units).toBe(-3);
    expect(delta.products[0]?.units).toBe(-2);
  });

  it("takes a return out without un-counting the ticket it came from", () => {
    const delta = rollupDelta(ticket, -1, { countTicket: false });
    expect(delta.tickets).toBe(0);
    expect(delta.revenueCents).toBe(-590_000);
    expect(delta.invoicedCents).toBe(-590_000);
    expect(delta.units).toBe(-3);
  });

  const costed = {
    ...ticket,
    items: [{ ...cocaCola, unitCostCents: 150_000 }, { ...almacen, totalCents: 90_000 }],
  };

  it("counts the cost of the lines that have one, and what those lines charged", () => {
    const delta = rollupDelta(costed);
    expect(delta.costCents).toBe(300_000);
    expect(delta.costedRevenueCents).toBe(500_000);
    expect(delta.products.map((p) => [p.costCents, p.costedRevenueCents])).toEqual([
      [300_000, 500_000],
      [0, 0],
    ]);
  });

  it("takes the cost back out with a return that went back on the shelf", () => {
    const delta = rollupDelta(costed, -1, { countTicket: false });
    expect(delta.costCents).toBe(-300_000);
    expect(delta.costedRevenueCents).toBe(-500_000);
    expect(delta.products[0]).toMatchObject({ costCents: -300_000, costedRevenueCents: -500_000 });
  });

  it("leaves the cost spent when the returned goods were lost", () => {
    const delta = rollupDelta(costed, -1, { countTicket: false, goodsLost: true });
    // Plain zero, not the -0 that negating a zero gives.
    expect(delta.costCents).toBe(0);
    expect(delta.costedRevenueCents).toBe(-500_000);
    expect(delta.products[0]).toMatchObject({ costCents: 0, costedRevenueCents: -500_000 });
    expect(delta.products[1]).toMatchObject({ costCents: 0, costedRevenueCents: 0 });
  });
});

describe("periodKeysForRange", () => {
  it("covers whole months with month keys and the rest with day keys", () => {
    expect(periodKeysForRange("2026-08-30", "2026-10-02")).toEqual([
      "2026-08-30",
      "2026-08-31",
      "2026-09",
      "2026-10-01",
      "2026-10-02",
    ]);
    expect(periodKeysForRange("2026-01-01", "2026-12-31")).toHaveLength(12);
    expect(periodKeysForRange("2026-09-13", "2026-09-13")).toEqual(["2026-09-13"]);
    expect(periodKeysForRange("2026-09-01", "2026-09-29")).toHaveLength(29);
    expect(periodKeysForRange("2026-09-14", "2026-09-13")).toEqual([]);
  });
});

describe("previousRange", () => {
  it("is the same number of days ending the day before", () => {
    expect(previousRange("2026-09-01", "2026-09-30")).toEqual({
      fromDay: "2026-08-02",
      toDay: "2026-08-31",
    });
    expect(previousRange("2026-09-13", "2026-09-13")).toEqual({
      fromDay: "2026-09-12",
      toDay: "2026-09-12",
    });
  });
});

describe("summarizeDays", () => {
  function day(iso: string, overrides: Partial<DailyTotals> = {}): DailyTotals {
    return {
      day: iso,
      tickets: 2,
      revenueCents: 1_000,
      invoicedCents: 600,
      salesCents: 400,
      discountCents: 50,
      units: 5,
      hours: emptyHours(),
      payments: [{ method: "cash", tickets: 2, cents: 1_000 }],
      ...overrides,
    };
  }

  it("adds up days, hours, weekdays and payment methods", () => {
    const hours = emptyHours();
    hours[10] = { tickets: 2, cents: 1_000 };
    const summary = summarizeDays([
      day("2026-09-14", { hours }), // Monday
      day("2026-09-21", { payments: [{ method: "debit", tickets: 2, cents: 1_000 }] }), // Monday
      day("2026-09-13", { tickets: 1, revenueCents: 300, units: 1 }), // Sunday
    ]);
    expect(summary.tickets).toBe(5);
    expect(summary.revenueCents).toBe(2_300);
    expect(summary.invoicedCents).toBe(1_800);
    expect(summary.discountCents).toBe(150);
    expect(summary.units).toBe(11);
    expect(summary.averageTicketCents).toBe(460);
    expect(summary.averageDailySalesCents).toBe(767);
    expect(summary.unitsPerTicket).toBeCloseTo(2.2);
    expect(summary.hours[10]).toEqual({ tickets: 2, cents: 1_000 });
    expect(summary.weekdays[0]).toEqual({ tickets: 4, cents: 2_000 });
    expect(summary.weekdays[6]).toEqual({ tickets: 1, cents: 300 });
    expect(summary.payments).toEqual([
      { method: "cash", tickets: 4, cents: 2_000 },
      { method: "debit", tickets: 2, cents: 1_000 },
    ]);
  });

  it("averages revenue over only the days with at least one ticket", () => {
    const summary = summarizeDays([
      day("2026-09-01", { tickets: 3, revenueCents: 1_000 }),
      day("2026-09-02", { tickets: 0, revenueCents: 0 }),
      day("2026-12-21", { tickets: 1, revenueCents: 0 }),
    ]);
    expect(summary.averageDailySalesCents).toBe(500);
  });

  it("adds up the costs, taking a day from before they were recorded as none", () => {
    const summary = summarizeDays([
      day("2026-09-14", { costCents: 300, costedRevenueCents: 500 }),
      day("2026-09-15", { costCents: 100, costedRevenueCents: 250 }),
      day("2026-09-13"),
    ]);
    expect(summary.costCents).toBe(400);
    expect(summary.costedRevenueCents).toBe(750);
  });

  it("is all zeros for an empty period", () => {
    const summary = summarizeDays([]);
    expect(summary.tickets).toBe(0);
    expect(summary.averageTicketCents).toBe(0);
    expect(summary.averageDailySalesCents).toBe(0);
    expect(summary.unitsPerTicket).toBe(0);
    expect(summary.payments).toEqual([]);
  });
});

describe("rankProducts", () => {
  const rows = [
    { key: "a", barcode: "a", name: "A viejo", units: 1, revenueCents: 100, tickets: 1 },
    { key: "b", barcode: "b", name: "B", units: 10, revenueCents: 300, tickets: 5 },
    { key: "a", barcode: "a", name: "A nuevo", units: 4, revenueCents: 600, tickets: 3 },
    { key: "c", barcode: "c", name: "C", units: 0, revenueCents: 0, tickets: 0 },
  ];

  it("merges periods, keeps the latest name and ranks by revenue or units", () => {
    const byRevenue = rankProducts(rows);
    expect(byRevenue.map((r) => [r.key, r.name, r.units, r.revenueCents])).toEqual([
      ["a", "A nuevo", 5, 700],
      ["b", "B", 10, 300],
    ]);
    expect(byRevenue[0]?.revenueShare).toBeCloseTo(0.7);
    expect(rankProducts(rows, "units").map((r) => r.key)).toEqual(["b", "a"]);
  });

  it("ranks by profit, with the products sold without a cost last", () => {
    const ranked = rankProducts(
      [
        { key: "a", name: "A", units: 5, revenueCents: 700, tickets: 3 },
        { key: "b", name: "B", units: 10, revenueCents: 300, tickets: 5, costCents: 100, costedRevenueCents: 300 },
        { key: "c", name: "C", units: 1, revenueCents: 900, tickets: 1, costCents: 500, costedRevenueCents: 900 },
        { key: "b", name: "B", units: 1, revenueCents: 30, tickets: 1, costCents: 10, costedRevenueCents: 30 },
        { key: "d", name: "D", units: 1, revenueCents: 800, tickets: 1 },
        // Sold and returned damaged: nothing charged, its cost still spent.
        { key: "e", name: "E", units: 0, revenueCents: 0, tickets: 1, costCents: 200, costedRevenueCents: 0 },
      ],
      "profit",
    );
    expect(ranked.map((r) => [r.key, r.costCents, r.costedRevenueCents])).toEqual([
      ["c", 500, 900],
      ["b", 110, 330],
      ["e", 200, 0],
      ["d", 0, 0],
      ["a", 0, 0],
    ]);
  });
});

describe("profitOf", () => {
  it("is what the costed sales charged minus what they cost", () => {
    expect(profitOf({ revenueCents: 1_000, costCents: 600, costedRevenueCents: 1_000 })).toEqual({
      profitCents: 400,
      marginPercent: 40,
      coverage: 1,
    });
  });

  it("says how much of the sales had a cost", () => {
    const profit = profitOf({ revenueCents: 2_000, costCents: 300, costedRevenueCents: 500 });
    expect(profit?.profitCents).toBe(200);
    expect(profit?.marginPercent).toBe(40);
    expect(profit?.coverage).toBe(0.25);
  });

  it("is undefined when no sale had a cost", () => {
    expect(profitOf({ revenueCents: 2_000 })).toBeUndefined();
    expect(profitOf({ revenueCents: 2_000, costCents: 0, costedRevenueCents: 0 })).toBeUndefined();
  });

  it("has no margin when the costed sales charged nothing", () => {
    // A lost return on a day with no other costed sale.
    const profit = profitOf({ revenueCents: -500, costCents: 0, costedRevenueCents: -500 });
    expect(profit?.profitCents).toBe(-500);
    expect(profit?.marginPercent).toBeUndefined();
    expect(profit?.coverage).toBe(1);
  });

  it("gives no share when returns leave no revenue to take it from", () => {
    // $ 800 sold without a cost and $ 200 with one, then $ 1.200 returned
    // from the lines without a cost: part of the sales had none.
    const profit = profitOf({ revenueCents: -200, costCents: 120, costedRevenueCents: 200 });
    expect(profit?.profitCents).toBe(80);
    expect(profit?.coverage).toBeUndefined();
  });

  it("gives no share when the lines without a cost net below zero", () => {
    const profit = profitOf({ revenueCents: 500, costCents: 400, costedRevenueCents: 700 });
    expect(profit?.coverage).toBeUndefined();
  });
});

describe("daysOfCover", () => {
  it("divides stock by the period's daily pace", () => {
    expect(daysOfCover(30, 60, 30)).toBe(15);
    expect(daysOfCover(-5, 60, 30)).toBe(0);
    expect(daysOfCover(30, 0, 30)).toBeUndefined();
  });
});
