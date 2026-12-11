import { v } from "convex/values";
import {
  emptyHours,
  rollupDelta,
  type RollupOptions,
  type RollupTicket,
} from "@arca-sdk/core/analytics";
import { isIsoDate, isValidUtcOffset } from "@arca-sdk/core/format";
import { requireUserId } from "./auth";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";

/**
 * Argentina's offset (UTC-3, without daylight saving time): the day a
 * ticket counts toward when the request did not say which timezone it came
 * from, as a page loaded before the browser started sending it.
 */
const DEFAULT_UTC_OFFSET_MINUTES = -180;

/**
 * The timezone a ticket's day and hour are taken in: the browser's when it
 * sent one (see localUtcOffsetMinutes), Argentina's otherwise.
 */
export function resolveUtcOffset(offset: number | undefined): number {
  if (offset === undefined) return DEFAULT_UTC_OFFSET_MINUTES;
  if (!isValidUtcOffset(offset)) {
    throw new Error("El huso horario del navegador no es válido.");
  }
  return offset;
}

/**
 * Folds a recorded ticket into the user's daily rollup (see dailyTotals in
 * the schema). Must run in the same Convex transaction as the insert of the
 * invoice or sale, so the rollup can never drift from the tickets it
 * summarizes. `sign` = -1 takes a ticket back out.
 */
async function applyRollups(
  ctx: MutationCtx,
  userId: string,
  ticket: RollupTicket,
  sign: 1 | -1 = 1,
  options: RollupOptions = {},
): Promise<void> {
  const delta = rollupDelta(ticket, sign, options);
  const existing = await ctx.db
    .query("dailyTotals")
    .withIndex("by_user_day", (q) => q.eq("userId", userId).eq("day", delta.day))
    .unique();
  const totals = existing ?? {
    tickets: 0,
    revenueCents: 0,
    invoicedCents: 0,
    salesCents: 0,
    hours: emptyHours(),
  };
  const next = {
    tickets: totals.tickets + delta.tickets,
    revenueCents: totals.revenueCents + delta.revenueCents,
    invoicedCents: totals.invoicedCents + delta.invoicedCents,
    salesCents: totals.salesCents + delta.salesCents,
    hours: totals.hours.map((slot, hour) =>
      hour === delta.hour
        ? {
            tickets: slot.tickets + delta.tickets,
            cents: slot.cents + delta.revenueCents,
          }
        : slot,
    ),
  };
  if (existing) {
    await ctx.db.patch(existing._id, next);
  } else {
    await ctx.db.insert("dailyTotals", { userId, day: delta.day, ...next });
  }
}

/**
 * Folds an invoices row into the rollups: an approved factura adds its
 * amount, an approved nota de crédito takes it back out on its own day (the
 * factura it annuls was still a sale, so the ticket count stays), and a
 * rejected attempt adds nothing.
 */
export async function rollUpInvoice(
  ctx: MutationCtx,
  userId: string,
  row: Pick<Doc<"invoices">, "createdAt" | "amount" | "status" | "annulsId">,
  utcOffsetMinutes: number,
): Promise<void> {
  if (row.status !== "approved") return;
  const creditNote = row.annulsId !== undefined;
  await applyRollups(
    ctx,
    userId,
    {
      createdAt: row.createdAt,
      utcOffsetMinutes,
      // The web app bills amounts, not products: there are no lines.
      items: [],
      totalCents: Math.round(row.amount * 100),
      invoiced: true,
    },
    creditNote ? -1 : 1,
    { countTicket: !creditNote },
  );
}

/**
 * Folds a sales row (a ticket without invoice) into the rollups; `sign` =
 * -1 takes it back out, as when the sale gets its factura afterwards.
 */
export async function rollUpSale(
  ctx: MutationCtx,
  userId: string,
  row: Pick<Doc<"sales">, "createdAt" | "totalCents">,
  utcOffsetMinutes: number,
  sign: 1 | -1 = 1,
): Promise<void> {
  await applyRollups(
    ctx,
    userId,
    {
      createdAt: row.createdAt,
      utcOffsetMinutes,
      items: [],
      totalCents: row.totalCents,
      invoiced: false,
    },
    sign,
  );
}

/**
 * Most daily rows a report reads at once: about three years. A longer
 * range is cut at the end and the page says so; the query returns one row
 * more than this as the "there is more" signal.
 */
export const DAILY_TOTALS_LIMIT = 1100;

/** The calling user's daily rollups with `fromDay <= day <= toDay`, oldest first. */
export const listDailyTotals = query({
  args: { fromDay: v.string(), toDay: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    if (!isIsoDate(args.fromDay) || !isIsoDate(args.toDay)) {
      throw new Error("El rango de fechas no es válido.");
    }
    return await ctx.db
      .query("dailyTotals")
      .withIndex("by_user_day", (q) =>
        q.eq("userId", userId).gte("day", args.fromDay).lte("day", args.toDay),
      )
      .take(DAILY_TOTALS_LIMIT + 1);
  },
});

/* -------------------------------------------------------------------------
 * Backfill. The rollups exist from the deploy that introduced them; the
 * tickets recorded before that are folded in by this internal mutation, run
 * from the CLI, once per deployment (`--prod` for production):
 *
 *   npx convex run --prod analytics:backfill '{"utcOffsetMinutes": -180}'
 *
 * A row is counted exactly once: recordInvoice and recordSale stamp
 * `rolledUpAt` on every row they insert, the backfill only visits rows
 * without the stamp and stamps them as it goes, so running it again (or a
 * second run started by mistake while one is in flight — Convex serializes
 * the conflicting writes) never double-counts. `utcOffsetMinutes` is the
 * timezone the old tickets are counted in (-180 for Argentina). Both tables
 * are walked a page at a time by transactions that reschedule themselves.
 * ------------------------------------------------------------------------- */

/**
 * Tickets per backfill transaction. Each costs one read and one write of
 * its day's rollup plus the stamp, far inside a mutation's limits.
 */
const BACKFILL_PAGE = 200;

export const backfill = internalMutation({
  args: {
    utcOffsetMinutes: v.number(),
    table: v.optional(v.union(v.literal("invoices"), v.literal("sales"))),
  },
  handler: async (ctx, args) => {
    const utcOffsetMinutes = resolveUtcOffset(args.utcOffsetMinutes);
    const table = args.table ?? "invoices";
    // No cursor: every transaction stamps the rows it counted, so the index
    // of unstamped rows is the queue itself and each run starts at its head.
    const rows = await ctx.db
      .query(table)
      .withIndex("by_rolledUpAt", (q) => q.eq("rolledUpAt", undefined))
      .take(BACKFILL_PAGE);

    const now = Date.now();
    for (const row of rows) {
      // Stamped in the same transaction as the rollup write, so a ticket
      // is either counted and marked or neither.
      if (table === "invoices") {
        await rollUpInvoice(ctx, row.userId, row as Doc<"invoices">, utcOffsetMinutes);
        await ctx.db.patch(row._id, { rolledUpAt: now });
      } else {
        const sale = row as Doc<"sales">;
        await rollUpSale(ctx, sale.userId, sale, utcOffsetMinutes);
        await ctx.db.patch(sale._id, {
          rolledUpAt: now,
          rolledUpUtcOffsetMinutes: utcOffsetMinutes,
        });
      }
    }

    const done = rows.length === 0;
    if (!done) {
      await ctx.scheduler.runAfter(0, internal.analytics.backfill, {
        utcOffsetMinutes,
        table,
      });
    } else if (table === "invoices") {
      await ctx.scheduler.runAfter(0, internal.analytics.backfill, {
        utcOffsetMinutes,
        table: "sales",
      });
    }
    return { table, processed: rows.length, done };
  },
});
