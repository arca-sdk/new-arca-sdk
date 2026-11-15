import { describe, expect, it } from "vitest";
import {
  availableUnits,
  buyerProblem,
  centsLeftToReturn,
  hasPaymentToReview,
  linesLeftToReturn,
  isImageOfProduct,
  isOwnProductImage,
  isValidStoreSlug,
  normalizeBuyer,
  normalizeStoreSlug,
  orderPageUrl,
  paymentUpdate,
  REFUND_REQUEST_HOLD_MS,
  refundInFlight,
  storeCartTotals,
  unitSalePriceCents,
} from "./store.ts";

describe("normalizeStoreSlug", () => {
  it("lowercases, drops accents and joins words with single dashes", () => {
    expect(normalizeStoreSlug("  Almacén Don Pepe ")).toBe("almacen-don-pepe");
    expect(normalizeStoreSlug("Kiosco  24hs!!")).toBe("kiosco-24hs");
    expect(normalizeStoreSlug("--Ñandú--")).toBe("nandu");
  });
});

describe("isValidStoreSlug", () => {
  it("takes lowercase words joined by single dashes", () => {
    expect(isValidStoreSlug("almacen-don-pepe")).toBe(true);
    expect(isValidStoreSlug("abc")).toBe(true);
  });

  it("refuses short, long, uppercase and badly dashed addresses", () => {
    expect(isValidStoreSlug("ab")).toBe(false);
    expect(isValidStoreSlug("a".repeat(41))).toBe(false);
    expect(isValidStoreSlug("Almacen")).toBe(false);
    expect(isValidStoreSlug("almacen--pepe")).toBe(false);
    expect(isValidStoreSlug("-almacen")).toBe(false);
    expect(isValidStoreSlug("almacén")).toBe(false);
  });
});

describe("buyerProblem", () => {
  const buyer = normalizeBuyer({
    name: "  Ana   Pérez ",
    email: " Ana@Example.com ",
    phone: "11 5555-1234",
  });

  it("accepts a complete buyer, normalized", () => {
    expect(buyer).toEqual({
      name: "Ana Pérez",
      email: "ana@example.com",
      phone: "11 5555-1234",
    });
    expect(buyerProblem(buyer)).toBeUndefined();
  });

  it("names the first unusable field", () => {
    expect(buyerProblem({ ...buyer, name: "A" })).toMatch(/nombre/);
    expect(buyerProblem({ ...buyer, email: "ana@" })).toMatch(/email/);
    expect(buyerProblem({ ...buyer, phone: "1234" })).toMatch(/teléfono/);
    expect(buyerProblem({ ...buyer, phone: "11 5555 1234 int. 2" })).toMatch(
      /teléfono/,
    );
  });
});

describe("unitSalePriceCents", () => {
  it("applies a percentage or a sale price to one unit", () => {
    expect(
      unitSalePriceCents({
        unitPriceCents: 10_000,
        discount: { kind: "percent", percent: 20 },
      }),
    ).toBe(8_000);
    expect(
      unitSalePriceCents({
        unitPriceCents: 10_000,
        discount: { kind: "price", salePriceCents: 7_500 },
      }),
    ).toBe(7_500);
  });

  it("keeps the list price for a promotion that needs more units", () => {
    expect(
      unitSalePriceCents({
        unitPriceCents: 10_000,
        discount: { kind: "nForM", buy: 2, pay: 1 },
      }),
    ).toBe(10_000);
  });
});

describe("storeCartTotals", () => {
  it("pools the units of one promotion across products, like the register", () => {
    const twoForOne = {
      discount: { kind: "nForM", buy: 2, pay: 1 } as const,
      promotionId: "promo",
    };
    const totals = storeCartTotals([
      { product: { unitPriceCents: 1_000, ...twoForOne }, quantity: 1 },
      { product: { unitPriceCents: 1_000, ...twoForOne }, quantity: 1 },
      { product: { unitPriceCents: 500 }, quantity: 3 },
    ]);
    expect(totals.listCents).toBe(3_500);
    expect(totals.totalCents).toBe(2_500);
    expect(totals.lineTotalsCents.reduce((a, b) => a + b, 0)).toBe(2_500);
    expect(totals.lineTotalsCents[2]).toBe(1_500);
  });
});

describe("availableUnits", () => {
  it("is null without stock tracking and never negative", () => {
    expect(availableUnits(undefined)).toBeNull();
    expect(availableUnits(4)).toBe(4);
    expect(availableUnits(-2)).toBe(0);
  });
});

describe("isOwnProductImage", () => {
  const pathname = "products/org_1/abc-x1y2.webp";
  const url = `https://storeid123.public.blob.vercel-storage.com/${pathname}`;

  it("accepts the business's own Blob upload", () => {
    expect(isOwnProductImage("org_1", { url, pathname })).toBe(true);
  });

  it("refuses another business, another host or a mismatched path", () => {
    expect(isOwnProductImage("org_2", { url, pathname })).toBe(false);
    expect(
      isOwnProductImage("org_1", {
        url: url.replace("public.blob.vercel-storage.com", "evil.example"),
        pathname,
      }),
    ).toBe(false);
    expect(
      isOwnProductImage("org_1", { url: url.replace("https:", "http:"), pathname }),
    ).toBe(false);
    expect(
      isOwnProductImage("org_1", { url, pathname: "products/org_1/other.webp" }),
    ).toBe(false);
    expect(isOwnProductImage("org_1", { url: `${url}?x=1`, pathname })).toBe(false);
    expect(isOwnProductImage("org_1", { url: "not a url", pathname })).toBe(false);
  });
});

describe("orderPageUrl", () => {
  it("keeps the store's address on the POS's hosts", () => {
    expect(orderPageUrl("https://pos.sur.uno", "demo", "o1", "a+b")).toBe(
      "https://pos.sur.uno/store/demo/order/o1?token=a%2Bb",
    );
    expect(orderPageUrl("http://localhost:4001", "demo", "o1", "t")).toBe(
      "http://localhost:4001/store/demo/order/o1?token=t",
    );
  });

  it("is at the root on the store's own domain", () => {
    expect(orderPageUrl("https://mitienda.com", "demo", "o1", "t")).toBe(
      "https://mitienda.com/order/o1?token=t",
    );
  });
});

describe("isImageOfProduct", () => {
  it("takes only a file named after the product", () => {
    expect(isImageOfProduct("org_1", "p1", "products/org_1/p1-x1y2.webp")).toBe(true);
    expect(isImageOfProduct("org_1", "p1", "products/org_1/p1.jpg")).toBe(true);
  });

  it("refuses another product's file, even one whose id starts the same", () => {
    expect(isImageOfProduct("org_1", "p1", "products/org_1/p2-x1y2.webp")).toBe(false);
    expect(isImageOfProduct("org_1", "p1", "products/org_1/p10-x1y2.webp")).toBe(false);
    expect(isImageOfProduct("org_1", "p1", "products/org_2/p1-x1y2.webp")).toBe(false);
  });
});

describe("paymentUpdate", () => {
  const approved = {
    id: "p1",
    status: "approved",
    amountCents: 1_000,
    currency: "ARS",
  };
  const pending = { status: "pending" as const, totalCents: 1_000 };

  it("pays an unpaid order with an approved payment of its exact total in pesos", () => {
    expect(paymentUpdate(pending, approved)).toEqual({ kind: "pay" });
    expect(paymentUpdate({ ...pending, status: "expired" }, approved)).toEqual({ kind: "pay" });
  });

  it("keeps the latest attempt of an unpaid order", () => {
    const rejected = { ...approved, status: "rejected" };
    expect(paymentUpdate(pending, rejected)).toEqual({ kind: "patch", payment: rejected });
  });

  it("sets aside an approved payment for another amount or currency", () => {
    const short = { ...approved, amountCents: 900 };
    expect(paymentUpdate(pending, short)).toEqual({
      kind: "patch",
      payment: short,
      unmatchedPayments: [short],
    });
    const dollars = { ...approved, id: "p2", currency: "USD" };
    expect(paymentUpdate({ ...pending, unmatchedPayments: [short] }, dollars)).toEqual({
      kind: "patch",
      payment: dollars,
      unmatchedPayments: [short, dollars],
    });
  });

  it("sets aside a second approved payment of a paid order", () => {
    const paid = { status: "paid" as const, totalCents: 1_000, payment: approved };
    const second = { ...approved, id: "p2" };
    expect(paymentUpdate(paid, second)).toEqual({
      kind: "patch",
      unmatchedPayments: [second],
    });
    expect(paymentUpdate(paid, { ...second, status: "rejected" })).toEqual({ kind: "ignore" });
  });

  it("follows the later states of the paying payment and of the ones set aside", () => {
    const refunded = { ...approved, status: "refunded" };
    const paid = { status: "paid" as const, totalCents: 1_000, payment: approved };
    expect(paymentUpdate(paid, refunded)).toEqual({ kind: "patch", payment: refunded });

    const second = { ...approved, id: "p2" };
    const secondRefunded = { ...second, status: "refunded" };
    expect(
      paymentUpdate({ ...paid, unmatchedPayments: [second] }, secondRefunded),
    ).toEqual({ kind: "patch", unmatchedPayments: [secondRefunded] });

    const short = { ...approved, amountCents: 900 };
    const shortRefunded = { ...short, status: "refunded" };
    expect(
      paymentUpdate({ ...pending, payment: short, unmatchedPayments: [short] }, shortRefunded),
    ).toEqual({ kind: "patch", payment: shortRefunded, unmatchedPayments: [shortRefunded] });
  });
});

describe("paymentUpdate with reads that arrive out of order", () => {
  const approved = { id: "p1", status: "approved", amountCents: 1_000, currency: "ARS" };
  const refunded = { ...approved, status: "refunded" };

  it("never pays an order with an older read of a payment already refunded", () => {
    expect(
      paymentUpdate({ status: "pending", totalCents: 1_000, payment: refunded }, approved),
    ).toEqual({ kind: "ignore" });
  });

  it("keeps a refund and an approval over older states of the same payment", () => {
    const paid = { status: "paid" as const, totalCents: 1_000, payment: refunded };
    expect(paymentUpdate(paid, approved)).toEqual({ kind: "ignore" });
    expect(
      paymentUpdate({ ...paid, payment: approved }, { ...approved, status: "in_process" }),
    ).toEqual({ kind: "ignore" });
    const second = { ...refunded, id: "p2" };
    expect(
      paymentUpdate({ ...paid, unmatchedPayments: [second] }, { ...second, status: "approved" }),
    ).toEqual({ kind: "ignore" });
    expect(
      paymentUpdate({ ...paid, payment: refunded }, { ...approved, status: "charged_back" }),
    ).toEqual({ kind: "patch", payment: { ...approved, status: "charged_back" } });
  });

  it("keeps a partial refund over an older read of the payment without it", () => {
    const partly = { ...approved, refundedCents: 400 };
    const paid = { status: "paid" as const, totalCents: 1_000, payment: partly };
    expect(paymentUpdate(paid, approved)).toEqual({ kind: "ignore" });
    expect(paymentUpdate(paid, { ...approved, refundedCents: 300 })).toEqual({ kind: "ignore" });
    expect(paymentUpdate(paid, { ...approved, refundedCents: 700 })).toEqual({
      kind: "patch",
      payment: { ...approved, refundedCents: 700 },
    });
    // The full refund may come without its amount.
    expect(paymentUpdate(paid, refunded)).toEqual({ kind: "patch", payment: refunded });
  });

  it("keeps a second payment seen refunded first, so its late approval changes nothing", () => {
    const paid = { status: "paid" as const, totalCents: 1_000, payment: approved };
    const second = { ...refunded, id: "p2" };
    expect(paymentUpdate(paid, second)).toEqual({
      kind: "patch",
      unmatchedPayments: [second],
    });
    expect(
      paymentUpdate({ ...paid, unmatchedPayments: [second] }, { ...second, status: "approved" }),
    ).toEqual({ kind: "ignore" });
  });
});

describe("hasPaymentToReview", () => {
  it("is true while a set-aside payment is still approved", () => {
    const payment = { id: "p1", status: "approved", amountCents: 1, currency: "ARS" };
    expect(hasPaymentToReview([payment])).toBe(true);
    expect(hasPaymentToReview([{ ...payment, status: "refunded" }])).toBe(false);
    expect(hasPaymentToReview(undefined)).toBe(false);
  });
});

describe("linesLeftToReturn", () => {
  it("asks for the units earlier returns left, skipping lines given back in full", () => {
    const items = [{ quantity: 3 }, { quantity: 1 }, { quantity: 2 }];
    expect(linesLeftToReturn(items, [1, 1, 0])).toEqual([
      { line: 0, quantity: 2 },
      { line: 2, quantity: 2 },
    ]);
    expect(linesLeftToReturn(items, [3, 1, 2])).toEqual([]);
    expect(linesLeftToReturn([{ quantity: 2 }], [])).toEqual([{ line: 0, quantity: 2 }]);
  });
});

describe("centsLeftToReturn", () => {
  const items = [
    { quantity: 2, unitPriceCents: 1000, totalCents: 2000 },
    // The free unit of a 2x1, on its own line.
    { quantity: 1, unitPriceCents: 1000, totalCents: 0 },
  ];

  it("adds up what the units left would refund", () => {
    expect(centsLeftToReturn(items, [])).toBe(2000);
    expect(centsLeftToReturn(items, [1, 0])).toBe(1000);
    expect(centsLeftToReturn([{ quantity: 3, unitPriceCents: 500 }], [1])).toBe(1000);
  });

  it("is zero when only units charged nothing are left", () => {
    expect(centsLeftToReturn(items, [2, 0])).toBe(0);
    expect(centsLeftToReturn(items, [2, 1])).toBe(0);
  });
});

describe("refundInFlight", () => {
  it("holds for a while after the refund was asked for", () => {
    const requestedAt = 1_000_000;
    expect(refundInFlight({ requestedAt }, requestedAt)).toBe(true);
    expect(refundInFlight({ requestedAt }, requestedAt + REFUND_REQUEST_HOLD_MS - 1)).toBe(true);
    expect(refundInFlight({ requestedAt }, requestedAt + REFUND_REQUEST_HOLD_MS)).toBe(false);
    expect(refundInFlight(undefined, requestedAt)).toBe(false);
  });
});
