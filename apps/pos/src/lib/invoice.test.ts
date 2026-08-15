import { describe, expect, it } from "vitest";
import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  VOUCHER_TYPE_BY_CLASS,
} from "./invoice.ts";

describe("availableInvoiceClasses", () => {
  it("Monotributo only issues C", () => {
    expect(availableInvoiceClasses("monotributo")).toEqual(["C"]);
  });

  it("Responsable Inscripto defaults to B, with A available on request", () => {
    expect(availableInvoiceClasses("responsable_inscripto")).toEqual(["B", "A"]);
  });
});

describe("VOUCHER_TYPE_BY_CLASS", () => {
  it("maps to the WSFE CbteTipo ids", () => {
    expect(VOUCHER_TYPE_BY_CLASS).toEqual({ A: 1, B: 6, C: 11 });
  });
});

describe("computeInvoiceAmounts", () => {
  it("Factura C: net equals total, no IVA breakdown", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 121_000, quantity: 2, ivaRateId: 5 }],
      "C",
    );
    expect(amounts).toEqual({
      totalCents: 242_000,
      netCents: 242_000,
      ivaCents: 0,
      buckets: [],
    });
  });

  it("Factura B at 21%: gross 1210.00 splits into net 1000.00 + IVA 210.00", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 121_000, quantity: 1, ivaRateId: 5 }],
      "B",
    );
    expect(amounts).toEqual({
      totalCents: 121_000,
      netCents: 100_000,
      ivaCents: 21_000,
      buckets: [{ id: 5, baseCents: 100_000, importeCents: 21_000 }],
    });
  });

  it("groups by rate: same rate accumulates into one bucket (ids must not repeat)", () => {
    const amounts = computeInvoiceAmounts(
      [
        { unitPriceCents: 60_500, quantity: 1, ivaRateId: 5 },
        { unitPriceCents: 60_500, quantity: 1, ivaRateId: 5 },
        { unitPriceCents: 110_500, quantity: 1, ivaRateId: 4 },
      ],
      "A",
    );
    expect(amounts.buckets).toHaveLength(2);
    const at21 = amounts.buckets.find((b) => b.id === 5)!;
    const at105 = amounts.buckets.find((b) => b.id === 4)!;
    expect(at21).toEqual({ id: 5, baseCents: 100_000, importeCents: 21_000 });
    expect(at105).toEqual({ id: 4, baseCents: 100_000, importeCents: 10_500 });
    expect(amounts.totalCents).toBe(231_500);
    expect(amounts.netCents).toBe(200_000);
    expect(amounts.ivaCents).toBe(31_500);
  });

  it("ImpTotal always equals ImpNeto + ImpIVA, even with awkward amounts", () => {
    for (const cents of [1, 99, 12_345, 100_001, 33_333_333]) {
      for (const rate of [3, 4, 5, 6, 8, 9]) {
        const amounts = computeInvoiceAmounts(
          [{ unitPriceCents: cents, quantity: 3, ivaRateId: rate }],
          "B",
        );
        expect(amounts.netCents + amounts.ivaCents).toBe(amounts.totalCents);
      }
    }
  });

  it("each bucket's Importe stays within ARCA's 0.01 tolerance of BaseImp × rate (obs 1006, §6)", () => {
    // base is within half a cent of gross/(1+rate), so the deviation of
    // importe (= gross − base) from base × rate is at most (1+rate)/2 cents
    // — 0.605 cents at 21%, always under the service's 1-cent tolerance.
    for (const cents of [7, 101, 9_999, 1_234_567]) {
      const amounts = computeInvoiceAmounts(
        [{ unitPriceCents: cents, quantity: 1, ivaRateId: 5 }],
        "B",
      );
      const bucket = amounts.buckets[0]!;
      expect(
        Math.abs(bucket.importeCents - bucket.baseCents * 0.21),
      ).toBeLessThan(1);
    }
  });

  it("a 0% product yields an Id 3 bucket with zero IVA (allowed when ImpIVA is 0)", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 50_000, quantity: 1, ivaRateId: 3 }],
      "B",
    );
    expect(amounts.buckets).toEqual([
      { id: 3, baseCents: 50_000, importeCents: 0 },
    ]);
    expect(amounts.ivaCents).toBe(0);
  });

  it("defaults a line without a rate to 21%", () => {
    const amounts = computeInvoiceAmounts(
      [{ unitPriceCents: 121_000, quantity: 1 }],
      "B",
    );
    expect(amounts.buckets[0]?.id).toBe(5);
  });
});
