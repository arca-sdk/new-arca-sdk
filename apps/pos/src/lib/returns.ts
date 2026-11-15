import { useSyncExternalStore } from "react";
import type { FunctionReturnType } from "convex/server";
import { PAYMENT_METHODS, refundCents, type PaymentMethod } from "@arca-sdk/core/invoice";
import type { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type {
  CreateReturnResult,
  ReturnRef,
  UnlinkedReturnRequest,
} from "#/server/functions";

/**
 * Returns and exchanges at the register. A return gives back units of one
 * ticket (see ReturnDialog); an exchange is a return whose refund pays for
 * part of a new sale, so the customer pays, or gets back, only the
 * difference. The register records it as two vouchers, like any fiscal
 * point of sale: the return (a nota de crédito, or a devolución for a
 * ticket without invoice) and the new sale.
 */

/** A ticket as `returns.getReturnable` answers it: its lines with what was already given back. */
export type ReturnableTicket = NonNullable<
  FunctionReturnType<typeof api.returns.getReturnable>
>;

/** The getReturnable arguments for a ticket the register names by kind and id. */
export function returnableArgs(ref: ReturnRef) {
  return {
    ref:
      ref.kind === "invoice"
        ? { kind: "invoice" as const, id: ref.id as Id<"invoices"> }
        : { kind: "sale" as const, id: ref.id as Id<"sales"> },
  };
}

/* -------------------------------------------------------------------------
 * Scanning what comes back.
 * ------------------------------------------------------------------------- */

/** What a scan in the return dialog did. */
export type ReturnScan =
  /** One more unit of `line` comes back. */
  | { kind: "marked"; line: number }
  /** The ticket has no line of the product. */
  | { kind: "notOnTicket" }
  /** Every unit of the product on the ticket is already marked to come back. */
  | { kind: "allMarked"; line: number }
  /** Every unit of the product on the ticket was given back by earlier returns. */
  | { kind: "allReturned"; line: number };

/**
 * Which line a scanned unit comes back from: the first of the product's
 * `matches` (see linesWithCode) that still has a unit not marked yet. A
 * product sold on two lines fills the first before the second.
 */
export function markScannedUnit(
  matches: readonly number[],
  lines: readonly { remaining: number; marked: number }[],
): ReturnScan {
  const first = matches[0];
  if (first === undefined) return { kind: "notOnTicket" };
  const open = matches.find((index) => {
    const line = lines[index];
    return line !== undefined && line.marked < line.remaining;
  });
  if (open !== undefined) return { kind: "marked", line: open };
  const returned = matches.every((index) => (lines[index]?.remaining ?? 0) <= 0);
  return returned
    ? { kind: "allReturned", line: first }
    : { kind: "allMarked", line: first };
}

/* -------------------------------------------------------------------------
 * The exchange in progress.
 * ------------------------------------------------------------------------- */

/**
 * An exchange from the moment the cashier sends the returned units to the
 * register until the new sale is recorded. The units are picked in the
 * return dialog of a ticket, or, without one, scanned by an admin at
 * today's price (see UnlinkedReturnDialog); the new items are scanned on
 * the register like any ticket.
 */
export type Exchange = TicketExchange | UnlinkedExchange;

/** Units of one ticket given back. */
export interface TicketExchange extends ExchangeProgress {
  /** The ticket given back. */
  ref: ReturnRef;
  /** The ticket as listed ("Factura C" and "0001-00000007"), for the screen and the printed return. */
  original: ExchangeOriginal;
  /** Units given back per line of the ticket (0-based line index). */
  lines: { line: number; quantity: number }[];
}

/** Goods whose sale nobody could find, given back at the price agreed (an admin's). */
export interface UnlinkedExchange extends ExchangeProgress {
  unlinked: UnlinkedReturnLine[];
}

/** The ticket an exchange gives units back from, as listed. */
export interface ExchangeOriginal {
  title: string;
  voucher?: string;
  createdAt: number;
}

/** A product given back without its sale. */
export interface UnlinkedReturnLine {
  /** The code scanned (a scale label carries its own amount). */
  barcode: string;
  name: string;
  quantity: number;
  /** The price agreed per unit: today's, or less (see createUnlinkedReturn). */
  unitPriceCents: number;
}

/** What every exchange carries on its way to the register's charge. */
interface ExchangeProgress {
  /** Whether the returned units go back to stock. */
  restock: boolean;
  /**
   * The return's idempotency key. It is stored with the exchange, not kept
   * in the page, so a charge retried after a reload replays the return the
   * first attempt may have recorded instead of recording a second one.
   */
  returnOperationId: string;
  /**
   * Set (and stored) right before the return is first sent: how it was
   * priced and in which payment method. Its answer may be lost while the
   * server records it all the same, and then the ticket no longer shows
   * those units to give back; the register keeps charging what was sent,
   * under the same key, so the retry replays the return instead of being
   * refused, and the exchange cannot be dropped until the server says the
   * return was not recorded (see returnStateByOperation).
   */
  attempt?: {
    paymentMethod: PaymentMethod;
    credit: ReadyCredit;
    /** When it was first sent (ms). */
    at: number;
    /**
     * A return without its sale: the nota de crédito it went out as (the
     * charge was a factura), or null for a devolución sin factura (a
     * ticket). A retry sends the same, whichever button it comes from.
     */
    creditNote?: UnlinkedReturnRequest["creditNote"] | null;
  };
  /**
   * The return once recorded. From then on only the new sale is missing,
   * and the refund's payment method is the one the difference moves in.
   */
  returned?: CreateReturnResult;
  /**
   * The new sale's last request, noted right before it goes out (the
   * return is recorded by then) and kept until an answer says it recorded
   * nothing. While it has no answer the register asks the server what
   * became of it (see earlierCharge): the same ticket may be charged again
   * under the same key, which replays it, but a ticket edited since, or one
   * scanned again after a reload, has another key and would be a second
   * sale, and ending the exchange would refund what the customer paid with.
   */
  charge?: ExchangeCharge;
}

/** The request that charges an exchange's new sale: its kind, its idempotency key and when it was sent (ms). */
export interface ExchangeCharge {
  kind: "invoice" | "sale";
  operationId: string;
  at: number;
  /**
   * The server answered it, with an error. When it also holds nothing
   * under the key, nothing was recorded and nothing is on its way (a
   * ticket it refused, a receiver it could not validate, a rejected
   * factura), so there is no wait. When it holds a claim, the error only
   * said that another request of this charge is still running, or that
   * ARCA did not confirm: that one still has its time to land.
   */
  answered?: boolean;
}

/**
 * How long after it was sent a charge may still land on the server: a
 * ticket is one transaction, a factura waits on ARCA (the server takes a
 * claim for dead after this long, see IN_FLIGHT_MS in convex/invoices.ts).
 */
export const CHARGE_SETTLE_MS: Record<ExchangeCharge["kind"], number> = {
  sale: 15_000,
  invoice: 2 * 60_000,
};

/**
 * What the register knows about an exchange's charge that got no answer:
 *
 * - "recorded": the sale is stored; the exchange is over.
 * - "unsettled": it may be stored, or still land; a different charge
 *   would record a second sale, and ending the exchange would refund what
 *   the customer already paid with.
 * - "unconfirmed": the time to land has passed and ARCA never confirmed
 *   the factura; nothing is stored, and the cashier is told to check.
 * - "none": nothing was stored and nothing can land anymore.
 */
export type EarlierCharge = "recorded" | "unsettled" | "unconfirmed" | "none";

/**
 * `state` is what the server holds under the charge's key (see
 * returnStateByOperation; undefined while it loads), `settled` whether its
 * CHARGE_SETTLE_MS has passed, and `answered` whether the server answered
 * it with an error (see ExchangeCharge.answered).
 */
export function earlierCharge(
  state: "recorded" | "pending" | "none" | undefined,
  settled: boolean,
  answered = false,
): EarlierCharge {
  if (state === "recorded") return "recorded";
  if (state === undefined) return "unsettled";
  if (state === "none") return settled || answered ? "none" : "unsettled";
  return settled ? "unconfirmed" : "unsettled";
}

/** What the returned units are worth toward the new sale. */
export type ExchangeCredit =
  | { status: "loading" }
  /** The ticket can no longer give these units back (another return took them). */
  | { status: "unavailable"; reason: string }
  | ReadyCredit;

export interface ReadyCredit {
  status: "ready";
  lines: { name: string; quantity: number; refundCents: number }[];
  totalCents: number;
}

/**
 * The credit an exchange carries: what its return refunded once recorded;
 * what was sent, once it was sent (the ticket may already count those
 * units as returned); before that, the units priced against the ticket as
 * it stands. `ticket` is the getReturnable answer (undefined while it
 * loads, null when there is no such ticket to return), `ticketError` its
 * failure.
 */
export function exchangeCredit(
  exchange: Exchange,
  ticket: Pick<ReturnableTicket, "items"> | null | undefined,
  ticketError: boolean,
): ExchangeCredit {
  if (exchange.returned) return recordedCredit(exchange.returned);
  if (exchange.attempt) return exchange.attempt.credit;
  if ("unlinked" in exchange) return unlinkedCredit(exchange.unlinked);
  if (ticketError) {
    return {
      status: "unavailable",
      reason: "No se pudo cargar el ticket que se devuelve.",
    };
  }
  return priceExchange(exchange.lines, ticket);
}

/**
 * Prices the units an exchange gives back the way the server will (see
 * priceReturn): each line's charged total shared out per unit, after what
 * earlier returns took. `ticket` is undefined while it loads and null when
 * it no longer admits a return.
 */
export function priceExchange(
  lines: TicketExchange["lines"],
  ticket: Pick<ReturnableTicket, "items"> | null | undefined,
): ExchangeCredit {
  if (ticket === undefined) return { status: "loading" };
  if (ticket === null) {
    return { status: "unavailable", reason: "Ese ticket ya no admite devoluciones." };
  }
  const priced: ReadyCredit["lines"] = [];
  for (const { line, quantity } of lines) {
    const item = ticket.items[line];
    if (!item) {
      return { status: "unavailable", reason: "Ese ticket ya no tiene esa línea." };
    }
    const remaining = item.quantity - item.returnedQuantity;
    if (quantity > remaining) {
      return {
        status: "unavailable",
        reason:
          remaining <= 0
            ? `${item.name} ya se devolvió por completo.`
            : `De ${item.name} quedan ${remaining} por devolver.`,
      };
    }
    priced.push({
      name: item.name,
      quantity,
      refundCents: refundCents(item, item.returnedQuantity, quantity),
    });
  }
  return {
    status: "ready",
    lines: priced,
    totalCents: priced.reduce((sum, line) => sum + line.refundCents, 0),
  };
}

/** The ticket an exchange gives units back from; undefined for goods without their sale. */
export function exchangeOriginal(exchange: Exchange): ExchangeOriginal | undefined {
  return "ref" in exchange ? exchange.original : undefined;
}

/** What goods given back without their sale refund: the price agreed, per unit. */
export function unlinkedCredit(lines: readonly UnlinkedReturnLine[]): ReadyCredit {
  const priced = lines.map((line) => ({
    name: line.name,
    quantity: line.quantity,
    refundCents: line.unitPriceCents * line.quantity,
  }));
  return {
    status: "ready",
    lines: priced,
    totalCents: priced.reduce((sum, line) => sum + line.refundCents, 0),
  };
}

/** The credit of a return already recorded: what it refunded, line by line. */
export function recordedCredit(returned: CreateReturnResult): ReadyCredit {
  return {
    status: "ready",
    lines: returned.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      refundCents: item.totalCents,
    })),
    totalCents: returned.totalCents,
  };
}

/**
 * The exchange in progress lives in the tab's session storage: it survives
 * a reload, which matters once its return is recorded (the register must
 * not ask for it again), and the history page can start one and hand it to
 * the register. One per tab, kept with the business that started it: the
 * storage outlives a sign-out, and a register signed in to another business
 * must not credit this return against its own sales.
 */
const STORAGE_KEY = "pos:exchange";

interface Stored {
  orgId: string;
  exchange: Exchange;
}

const listeners = new Set<() => void>();
let current: Stored | undefined;
let loaded = false;

function stored(): Stored | undefined {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      current = raw === null ? undefined : parseStored(JSON.parse(raw));
    } catch {
      current = undefined;
    }
  }
  return current;
}

/**
 * Starts, advances or (with undefined) ends the exchange `orgId` has in
 * progress. One another business left in the tab is replaced.
 */
export function saveExchange(orgId: string, next: Exchange | undefined) {
  current = next && { orgId, exchange: next };
  loaded = true;
  try {
    if (current) {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    } else {
      window.sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage full or blocked: the exchange still lives in the page.
  }
  for (const listener of listeners) listener();
}

/** Changes the exchange `orgId` has in progress, if it has one. */
export function updateExchange(
  orgId: string,
  update: (exchange: Exchange) => Exchange | undefined,
) {
  const held = stored();
  if (held?.orgId === orgId) saveExchange(orgId, update(held.exchange));
}

/**
 * The exchange `orgId` has in progress, re-rendering when it changes. One
 * another business left in the tab stays out of sight.
 */
export function useExchange(orgId: string): Exchange | undefined {
  const held = useSyncExternalStore(subscribe, stored, noExchange);
  return held?.orgId === orgId ? held.exchange : undefined;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function noExchange(): undefined {
  return undefined;
}

/** What the storage held, if it is still an exchange and says whose. */
export function parseStored(value: unknown): Stored | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { orgId, exchange } = value as Partial<Stored>;
  const parsed = parseExchange(exchange);
  return typeof orgId === "string" && parsed ? { orgId, exchange: parsed } : undefined;
}

/**
 * What was stored, if it still has the shape of an exchange: a page of an
 * older or newer version may have written it.
 */
export function parseExchange(value: unknown): Exchange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const exchange = value as Partial<TicketExchange & UnlinkedExchange>;
  const progress =
    typeof exchange.restock === "boolean" &&
    typeof exchange.returnOperationId === "string" &&
    (exchange.attempt === undefined || isAttempt(exchange.attempt)) &&
    (exchange.returned === undefined || isReturned(exchange.returned)) &&
    (exchange.charge === undefined || isCharge(exchange.charge));
  if (!progress) return undefined;
  if ("unlinked" in exchange) {
    const lines = exchange.unlinked;
    const valid =
      Array.isArray(lines) &&
      lines.length > 0 &&
      lines.every(
        (line) =>
          typeof line?.barcode === "string" &&
          typeof line.name === "string" &&
          Number.isInteger(line.quantity) &&
          line.quantity > 0 &&
          Number.isInteger(line.unitPriceCents) &&
          line.unitPriceCents > 0,
      );
    return valid ? (exchange as UnlinkedExchange) : undefined;
  }
  const ref = exchange.ref;
  const original = exchange.original;
  const valid =
    typeof ref === "object" &&
    ref !== null &&
    (ref.kind === "invoice" || ref.kind === "sale") &&
    typeof ref.id === "string" &&
    typeof original === "object" &&
    original !== null &&
    typeof original.title === "string" &&
    typeof original.createdAt === "number" &&
    Array.isArray(exchange.lines) &&
    exchange.lines.length > 0 &&
    exchange.lines.every(
      (line) =>
        Number.isInteger(line?.line) &&
        line.line >= 0 &&
        Number.isInteger(line.quantity) &&
        line.quantity > 0,
    );
  return valid ? (exchange as TicketExchange) : undefined;
}

/** The fields of a recorded return the register shows and prints (see recordedCredit and ReturnResult). */
function isReturned(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const returned = value as Partial<CreateReturnResult>;
  return (
    typeof returned.createdAt === "number" &&
    typeof returned.totalCents === "number" &&
    typeof returned.restocked === "boolean" &&
    Array.isArray(returned.items) &&
    returned.items.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.name === "string" &&
        typeof item.quantity === "number" &&
        typeof item.totalCents === "number",
    )
  );
}

function isCharge(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const charge = value as Partial<ExchangeCharge>;
  return (
    (charge.kind === "invoice" || charge.kind === "sale") &&
    typeof charge.operationId === "string" &&
    typeof charge.at === "number" &&
    (charge.answered === undefined || typeof charge.answered === "boolean")
  );
}

function isAttempt(value: unknown): value is Exchange["attempt"] {
  if (typeof value !== "object" || value === null) return false;
  const attempt = value as NonNullable<Exchange["attempt"]>;
  return (
    PAYMENT_METHODS.includes(attempt.paymentMethod) &&
    typeof attempt.at === "number" &&
    attempt.credit?.status === "ready" &&
    Array.isArray(attempt.credit.lines) &&
    typeof attempt.credit.totalCents === "number"
  );
}
