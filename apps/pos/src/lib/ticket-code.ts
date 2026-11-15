/**
 * The code printed at the foot of every ticket the register sells (see
 * lookupCodeLines in @arca-sdk/print), so a customer who comes back to
 * return or exchange something hands over a ticket the register scans
 * instead of searching for it, however old it is.
 *
 * It is the ticket's kind (1, a ticket without invoice; 2, a factura) and
 * its emission timestamp in milliseconds, which both tables index per
 * business: 14 digits, printed as CODE128 and read by any scanner on any
 * keyboard layout. The timestamp needs no new field on the rows, so every
 * ticket already recorded can carry it on a reprint.
 */
export type TicketKind = "sale" | "invoice";

const KIND_DIGIT: Record<TicketKind, string> = { sale: "1", invoice: "2" };

/** The first emission a code can name: anything older is a product code. */
const FIRST_TICKET_MS = Date.UTC(2024, 0, 1);

/** The code of the ticket of `kind` emitted at `createdAt` (ms): always 14 digits. */
export function ticketLookupCode(kind: TicketKind, createdAt: number): string {
  return `${KIND_DIGIT[kind]}${String(Math.trunc(createdAt)).padStart(13, "0")}`;
}

/**
 * The ticket a scanned or typed code names, or undefined when it is not
 * one of these codes: a product's barcode, a voucher number. A timestamp
 * in the future (beyond a day of clock skew) is not a ticket either.
 */
export function parseTicketLookupCode(
  code: string,
  now = Date.now(),
): { kind: TicketKind; createdAt: number } | undefined {
  const match = /^([12])(\d{13})$/.exec(code.trim());
  if (!match) return undefined;
  const createdAt = Number(match[2]);
  if (createdAt < FIRST_TICKET_MS || createdAt > now + 86_400_000) return undefined;
  return { kind: match[1] === "1" ? "sale" : "invoice", createdAt };
}

/**
 * A factura's number as the customer reads it off the ticket: the whole
 * "0001-00000123" (point of sale and number), or the number alone ("123").
 * Undefined for anything else.
 */
export function parseVoucherNumber(
  text: string,
): { voucherNumber: number; pointOfSale?: number } | undefined {
  const full = /^(\d{1,5})\s*-\s*(\d{1,8})$/.exec(text.trim());
  if (full) {
    const pointOfSale = Number(full[1]);
    const voucherNumber = Number(full[2]);
    return pointOfSale > 0 && voucherNumber > 0
      ? { pointOfSale, voucherNumber }
      : undefined;
  }
  if (!/^\d{1,8}$/.test(text.trim())) return undefined;
  const voucherNumber = Number(text.trim());
  return voucherNumber > 0 ? { voucherNumber } : undefined;
}
