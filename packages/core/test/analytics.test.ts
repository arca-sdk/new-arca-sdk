import { describe, expect, it } from "vitest";
import {
  bucketLines,
  daysOfCover,
  emptyHours,
  periodKeysForRange,
  previousRange,
  productSalesKey,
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
      { key: "7790895000997", barcode: "7790895000997", name: "Coca Cola 1.5L", units: 3, revenueCents: 700_000 },
      { key: "200209", barcode: "200209", name: "Queso cremoso", units: 1, revenueCents: 150_000 },
      { key: "custom:almacen", barcode: undefined, name: "Almacen", units: 1, revenueCents: 100_000 },
    ]);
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
    expect(summary.unitsPerTicket).toBeCloseTo(2.2);
    expect(summary.hours[10]).toEqual({ tickets: 2, cents: 1_000 });
    expect(summary.weekdays[0]).toEqual({ tickets: 4, cents: 2_000 });
    expect(summary.weekdays[6]).toEqual({ tickets: 1, cents: 300 });
    expect(summary.payments).toEqual([
      { method: "cash", tickets: 4, cents: 2_000 },
      { method: "debit", tickets: 2, cents: 1_000 },
    ]);
  });

  it("is all zeros for an empty period", () => {
    const summary = summarizeDays([]);
    expect(summary.tickets).toBe(0);
    expect(summary.averageTicketCents).toBe(0);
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
});

describe("daysOfCover", () => {
  it("divides stock by the period's daily pace", () => {
    expect(daysOfCover(30, 60, 30)).toBe(15);
    expect(daysOfCover(-5, 60, 30)).toBe(0);
    expect(daysOfCover(30, 0, 30)).toBeUndefined();
  });
});
