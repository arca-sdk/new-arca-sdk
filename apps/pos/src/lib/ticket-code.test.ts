import { describe, expect, it } from "vitest";
import {
  parseTicketLookupCode,
  parseVoucherNumber,
  ticketLookupCode,
} from "./ticket-code.ts";

describe("ticket lookup codes", () => {
  const createdAt = Date.UTC(2026, 9, 12, 14, 30, 5, 123);
  const now = Date.UTC(2026, 9, 12, 15);

  it("round-trips each kind through 14 digits", () => {
    const sale = ticketLookupCode("sale", createdAt);
    const invoice = ticketLookupCode("invoice", createdAt);
    expect(sale).toMatch(/^1\d{13}$/);
    expect(invoice).toMatch(/^2\d{13}$/);
    expect(parseTicketLookupCode(sale, now)).toEqual({ kind: "sale", createdAt });
    expect(parseTicketLookupCode(` ${invoice} `, now)).toEqual({
      kind: "invoice",
      createdAt,
    });
  });

  it("is always 14 digits, so it always prints", () => {
    expect(ticketLookupCode("sale", 1_000)).toBe("10000000001000");
  });

  it("is not a product code, a voucher number or a ticket from the future", () => {
    expect(parseTicketLookupCode("7790001000017", now)).toBeUndefined();
    expect(parseTicketLookupCode("0001-00000042", now)).toBeUndefined();
    expect(parseTicketLookupCode("31760279405123", now)).toBeUndefined();
    // Too old to be one of ours: a 14-digit GTIN that starts with 1.
    expect(parseTicketLookupCode("10012345678905", now)).toBeUndefined();
    expect(
      parseTicketLookupCode(ticketLookupCode("sale", now + 2 * 86_400_000), now),
    ).toBeUndefined();
  });
});

describe("parseVoucherNumber", () => {
  it("reads the number alone or with its point of sale", () => {
    expect(parseVoucherNumber("123")).toEqual({ voucherNumber: 123 });
    expect(parseVoucherNumber("0001-00000123")).toEqual({
      pointOfSale: 1,
      voucherNumber: 123,
    });
    expect(parseVoucherNumber(" 2 - 45 ")).toEqual({ pointOfSale: 2, voucherNumber: 45 });
  });

  it("is nothing else: zero, a barcode, a name", () => {
    expect(parseVoucherNumber("0")).toBeUndefined();
    expect(parseVoucherNumber("0000-00000012")).toBeUndefined();
    expect(parseVoucherNumber("7790001000017")).toBeUndefined();
    expect(parseVoucherNumber("remera")).toBeUndefined();
  });
});
