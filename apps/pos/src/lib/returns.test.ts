import { describe, expect, it } from "vitest";
import {
  earlierCharge,
  exchangeCredit,
  exchangeOriginal,
  markScannedUnit,
  parseExchange,
  parseStored,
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
    const attempted: Exchange = {
      ...exchange,
      attempt: {
        paymentMethod: "transfer",
        at: 2_000,
        credit: { status: "ready", lines: [], totalCents: 100 },
      },
    };
    expect(parseExchange(JSON.parse(JSON.stringify(attempted)))).toEqual(attempted);
    expect(
      parseExchange({ ...attempted, attempt: { ...attempted.attempt, paymentMethod: "gold" } }),
    ).toBeUndefined();
  });

  it("drops anything that is not an exchange", () => {
    expect(parseExchange(null)).toBeUndefined();
    expect(parseExchange({ ...exchange, ref: { kind: "other", id: "x" } })).toBeUndefined();
    expect(parseExchange({ ...exchange, lines: [] })).toBeUndefined();
    expect(parseExchange({ ...exchange, lines: [{ line: 0, quantity: 0 }] })).toBeUndefined();
    expect(parseExchange({ ...exchange, returnOperationId: undefined })).toBeUndefined();
  });

  it("takes a recorded return and a charge only in the shape the register reads", () => {
    const returned = {
      createdAt: 3_000,
      items: [{ name: "Remera", quantity: 1, totalCents: 5000 }],
      totalCents: 5000,
      restocked: true,
    };
    const charged: Exchange = {
      ...exchange,
      returned,
      charge: { kind: "sale", operationId: "sale-op", at: 4_000, answered: true },
    };
    expect(parseExchange(JSON.parse(JSON.stringify(charged)))).toEqual(charged);
    // A return another version stored without its lines would break the screen.
    expect(parseExchange({ ...exchange, returned: {} })).toBeUndefined();
    expect(
      parseExchange({ ...exchange, returned: { ...returned, restocked: undefined } }),
    ).toBeUndefined();
    expect(
      parseExchange({ ...exchange, returned: { ...returned, items: [{}] } }),
    ).toBeUndefined();
    expect(
      parseExchange({ ...charged, charge: { kind: "sale", at: 4_000 } }),
    ).toBeUndefined();
  });

  it("keeps the business with what is stored", () => {
    expect(parseStored({ orgId: "org_1", exchange })).toEqual({
      orgId: "org_1",
      exchange,
    });
    // Stored before the business was kept: nobody's, so it is dropped.
    expect(parseStored(exchange)).toBeUndefined();
    expect(parseStored({ orgId: "org_1", exchange: null })).toBeUndefined();
  });
});

describe("earlierCharge", () => {
  it("is over once the server has the sale, however long ago it was sent", () => {
    expect(earlierCharge("recorded", false)).toBe("recorded");
    expect(earlierCharge("recorded", true)).toBe("recorded");
  });

  it("holds the register while the charge may still land", () => {
    expect(earlierCharge(undefined, false)).toBe("unsettled");
    expect(earlierCharge(undefined, true)).toBe("unsettled");
    expect(earlierCharge("none", false)).toBe("unsettled");
    expect(earlierCharge("pending", false)).toBe("unsettled");
  });

  it("lets go once it can no longer land, saying when ARCA never confirmed", () => {
    expect(earlierCharge("none", true)).toBe("none");
    expect(earlierCharge("pending", true)).toBe("unconfirmed");
  });

  it("does not wait for a charge the server refused and holds nothing of", () => {
    expect(earlierCharge("none", false, true)).toBe("none");
  });

  it("still waits when the answer was that another request of it is running", () => {
    expect(earlierCharge("pending", false, true)).toBe("unsettled");
    expect(earlierCharge(undefined, false, true)).toBe("unsettled");
    expect(earlierCharge("recorded", false, true)).toBe("recorded");
  });
});

describe("exchangeCredit", () => {
  const exchange: Exchange = {
    ref: { kind: "sale", id: "s1" },
    original: { title: "Ticket sin factura", createdAt: 1_000 },
    lines: [{ line: 0, quantity: 1 }],
    restock: true,
    returnOperationId: "op",
  };
  const ticket = {
    items: [
      {
        barcode: "1",
        name: "Remera",
        unitPriceCents: 5000,
        quantity: 1,
        totalCents: 5000,
        returnedQuantity: 0,
      },
    ],
  };
  const sent = {
    status: "ready" as const,
    lines: [{ name: "Remera", quantity: 1, refundCents: 5000 }],
    totalCents: 5000,
  };

  it("prices the units against the ticket until the return is sent", () => {
    expect(exchangeCredit(exchange, ticket, false)).toEqual(sent);
    expect(exchangeCredit(exchange, undefined, true)).toMatchObject({
      status: "unavailable",
    });
  });

  it("keeps what was sent once sent, though the ticket already counts it returned", () => {
    const attempted = {
      ...exchange,
      attempt: { paymentMethod: "debit" as const, credit: sent, at: 2_000 },
    };
    const returnedTicket = {
      items: [{ ...ticket.items[0]!, returnedQuantity: 1 }],
    };
    expect(exchangeCredit(attempted, returnedTicket, false)).toEqual(sent);
    expect(exchangeCredit(attempted, undefined, true)).toEqual(sent);
  });

  it("is what the recorded return refunded, once recorded", () => {
    const returned = {
      createdAt: 3_000,
      items: [{ name: "Remera", quantity: 1, totalCents: 4500 }],
      totalCents: 4500,
      paymentMethod: "cash" as const,
      restocked: true,
    };
    expect(exchangeCredit({ ...exchange, returned }, ticket, false)).toMatchObject({
      totalCents: 4500,
    });
  });
});

describe("an exchange without its sale", () => {
  const exchange: Exchange = {
    unlinked: [
      { barcode: "779", name: "Remera", quantity: 2, unitPriceCents: 4500 },
      { barcode: "780", name: "Medias", quantity: 1, unitPriceCents: 1200 },
    ],
    restock: true,
    returnOperationId: "op",
  };

  it("credits the price agreed per unit, with no ticket to load", () => {
    expect(exchangeCredit(exchange, undefined, false)).toEqual({
      status: "ready",
      lines: [
        { name: "Remera", quantity: 2, refundCents: 9000 },
        { name: "Medias", quantity: 1, refundCents: 1200 },
      ],
      totalCents: 10200,
    });
    expect(exchangeOriginal(exchange)).toBeUndefined();
  });

  it("is stored and taken back, with the kind of return it went out as", () => {
    const attempted: Exchange = {
      ...exchange,
      attempt: {
        paymentMethod: "cash",
        at: 1,
        credit: { status: "ready", lines: [], totalCents: 10200 },
        creditNote: { invoiceClass: "C" },
      },
    };
    expect(parseExchange(JSON.parse(JSON.stringify(attempted)))).toEqual(attempted);
    expect(
      parseExchange({ ...exchange, unlinked: [{ barcode: "779", name: "Remera", quantity: 1, unitPriceCents: 0 }] }),
    ).toBeUndefined();
    expect(parseExchange({ ...exchange, unlinked: [] })).toBeUndefined();
  });
});
