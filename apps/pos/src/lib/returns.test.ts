import { describe, expect, it } from "vitest";
import {
  markScannedUnit,
  parseExchange,
  priceExchange,
  recordedCredit,
  type Exchange,
} from "./returns.ts";

describe("markScannedUnit", () => {
  const lines = [
    { remaining: 2, marked: 0 },
    { remaining: 1, marked: 1 },
    { remaining: 0, marked: 0 },
    { remaining: 3, marked: 1 },
  ];

  it("marks one more unit of the first line of the product that has one left", () => {
    expect(markScannedUnit([0], lines)).toEqual({ kind: "marked", line: 0 });
    // Line 1 is fully marked, so the product's second line takes the unit.
    expect(markScannedUnit([1, 3], lines)).toEqual({ kind: "marked", line: 3 });
  });

  it("says when the product is not on the ticket", () => {
    expect(markScannedUnit([], lines)).toEqual({ kind: "notOnTicket" });
  });

  it("tells a product already marked in full from one returned before", () => {
    expect(markScannedUnit([1], lines)).toEqual({ kind: "allMarked", line: 1 });
    expect(markScannedUnit([2], lines)).toEqual({ kind: "allReturned", line: 2 });
    // Marked in full on one line, returned before on the other.
    expect(markScannedUnit([2, 1], lines)).toEqual({ kind: "allMarked", line: 2 });
  });
});

describe("priceExchange", () => {
  // 3 units that charged $100 together (a discount left them at $33,33…).
  const shirt = {
    barcode: "1",
    name: "Remera",
    unitPriceCents: 4000,
    quantity: 3,
    totalCents: 10000,
    returnedQuantity: 0,
  };
  const pants = {
    barcode: "2",
    name: "Pantalón",
    unitPriceCents: 25000,
    quantity: 1,
    totalCents: 25000,
    returnedQuantity: 0,
  };

  it("waits for the ticket, and says when it no longer admits a return", () => {
    expect(priceExchange([{ line: 0, quantity: 1 }], undefined)).toEqual({
      status: "loading",
    });
    expect(priceExchange([{ line: 0, quantity: 1 }], null)).toMatchObject({
      status: "unavailable",
    });
  });

  it("refunds each line's charged total shared out per unit, like the server", () => {
    expect(
      priceExchange(
        [
          { line: 0, quantity: 2 },
          { line: 1, quantity: 1 },
        ],
        { items: [shirt, pants] },
      ),
    ).toEqual({
      status: "ready",
      lines: [
        { name: "Remera", quantity: 2, refundCents: 6667 },
        { name: "Pantalón", quantity: 1, refundCents: 25000 },
      ],
      totalCents: 31667,
    });
  });

  it("continues where earlier returns of the line left off", () => {
    const credit = priceExchange([{ line: 0, quantity: 1 }], {
      items: [{ ...shirt, returnedQuantity: 2 }],
    });
    expect(credit).toMatchObject({ status: "ready", totalCents: 3333 });
  });

  it("refuses units another return already took", () => {
    expect(
      priceExchange([{ line: 0, quantity: 2 }], {
        items: [{ ...shirt, returnedQuantity: 2 }],
      }),
    ).toEqual({ status: "unavailable", reason: "De Remera quedan 1 por devolver." });
    expect(
      priceExchange([{ line: 1, quantity: 1 }], {
        items: [shirt, { ...pants, returnedQuantity: 1 }],
      }),
    ).toEqual({
      status: "unavailable",
      reason: "Pantalón ya se devolvió por completo.",
    });
  });
});

describe("recordedCredit", () => {
  it("is what the recorded return refunded", () => {
    expect(
      recordedCredit({
        createdAt: 1,
        items: [{ name: "Remera", quantity: 1, totalCents: 3333 }],
        totalCents: 3333,
        paymentMethod: "cash",
        restocked: true,
      }),
    ).toEqual({
      status: "ready",
      lines: [{ name: "Remera", quantity: 1, refundCents: 3333 }],
      totalCents: 3333,
    });
  });
});

describe("parseExchange", () => {
  const exchange: Exchange = {
    ref: { kind: "invoice", id: "inv1" },
    original: { title: "Factura C", voucher: "0001-00000007", createdAt: 1_000 },
    lines: [{ line: 0, quantity: 1 }],
    restock: true,
    returnOperationId: "op",
  };

  it("takes back what was stored", () => {
    expect(parseExchange(JSON.parse(JSON.stringify(exchange)))).toEqual(exchange);
  });

  it("drops anything that is not an exchange", () => {
    expect(parseExchange(null)).toBeUndefined();
    expect(parseExchange({ ...exchange, ref: { kind: "other", id: "x" } })).toBeUndefined();
    expect(parseExchange({ ...exchange, lines: [] })).toBeUndefined();
    expect(parseExchange({ ...exchange, lines: [{ line: 0, quantity: 0 }] })).toBeUndefined();
    expect(parseExchange({ ...exchange, returnOperationId: undefined })).toBeUndefined();
  });
});
