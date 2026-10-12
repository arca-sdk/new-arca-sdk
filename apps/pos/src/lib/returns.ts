import { useSyncExternalStore } from "react";
import type { FunctionReturnType } from "convex/server";
import { PAYMENT_METHODS, refundCents, type PaymentMethod } from "@arca-sdk/core/invoice";
import type { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { CreateReturnResult, ReturnRef } from "#/server/functions";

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
 * return dialog; the new items are scanned on the register like any ticket.
 */
export interface Exchange {
  /** The ticket given back. */
  ref: ReturnRef;
  /** The ticket as listed ("Factura C" and "0001-00000007"), for the screen and the printed return. */
  original: { title: string; voucher?: string; createdAt: number };
  /** Units given back per line of the ticket (0-based line index). */
  lines: { line: number; quantity: number }[];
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
  };
  /**
   * The return once recorded. From then on only the new sale is missing,
   * and the refund's payment method is the one the difference moves in.
   */
  returned?: CreateReturnResult;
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
  lines: Exchange["lines"],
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
 * the register. One per tab.
 */
const STORAGE_KEY = "pos:exchange";

const listeners = new Set<() => void>();
let current: Exchange | undefined;
let loaded = false;

/** The exchange in progress, if any. */
export function currentExchange(): Exchange | undefined {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      current = raw === null ? undefined : parseExchange(JSON.parse(raw));
    } catch {
      current = undefined;
    }
  }
  return current;
}

/** Starts, advances or (with undefined) ends the exchange in progress. */
export function saveExchange(next: Exchange | undefined) {
  current = next;
  loaded = true;
  try {
    if (next) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or blocked: the exchange still lives in the page.
  }
  for (const listener of listeners) listener();
}

/** The exchange in progress, re-rendering when it changes. */
export function useExchange(): Exchange | undefined {
  return useSyncExternalStore(subscribe, currentExchange, noExchange);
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

/**
 * What was stored, if it still has the shape of an exchange: a page of an
 * older or newer version may have written it.
 */
export function parseExchange(value: unknown): Exchange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const exchange = value as Partial<Exchange>;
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
    ) &&
    typeof exchange.restock === "boolean" &&
    typeof exchange.returnOperationId === "string" &&
    (exchange.attempt === undefined || isAttempt(exchange.attempt)) &&
    (exchange.returned === undefined ||
      (typeof exchange.returned === "object" && exchange.returned !== null));
  return valid ? (exchange as Exchange) : undefined;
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
