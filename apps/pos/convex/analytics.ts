import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import {
  emptyHours,
  rollupDelta,
  type RollupOptions,
  type RollupTicket,
} from "@arca-sdk/core/analytics";
import { isIsoDate, isValidUtcOffset } from "@arca-sdk/core/format";
import { isCreditNoteType } from "@arca-sdk/core/invoice";
import { requireOrgId } from "./auth";
import { mapConcurrent } from "./effect";
import { productForBarcode } from "./products";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";

/**
 * Folds a recorded ticket into the sales rollups (see dailyTotals and
 * productSales in the schema). Must run in the same Convex transaction as
 * the insert of the invoice or sale, so the rollups can never drift from
 * the tickets they summarize. `sign` = -1 takes a ticket back out.
 *
 * Every row is read and patched with running totals; Convex serializes
 * conflicting mutations and retries the loser, so two registers selling at
 * once are safe, merely not parallel on the shared day row.
 */
export async function applyRollups(
  ctx: MutationCtx,
  orgId: string,
  ticket: RollupTicket,
  sign: 1 | -1 = 1,
  options: RollupOptions = {},
): Promise<void> {
  const delta = rollupDelta(ticket, sign, options);

  const existing = await ctx.db
    .query("dailyTotals")
    .withIndex("by_org_day", (q) => q.eq("orgId", orgId).eq("day", delta.day))
    .unique();
  const totals = existing ?? {
    tickets: 0,
    revenueCents: 0,
    invoicedCents: 0,
    salesCents: 0,
    discountCents: 0,
    units: 0,
    costCents: 0,
    costedRevenueCents: 0,
    hours: emptyHours(),
    payments: [],
  };
  const hours = totals.hours.map((slot, hour) =>
    hour === delta.hour
      ? {
          tickets: slot.tickets + delta.tickets,
          cents: slot.cents + delta.revenueCents,
        }
      : slot,
  );
  let payments = totals.payments;
  if (delta.paymentMethod !== undefined) {
    const method = delta.paymentMethod;
    payments = payments.some((slot) => slot.method === method)
      ? payments.map((slot) =>
          slot.method === method
            ? {
                ...slot,
                tickets: slot.tickets + delta.tickets,
                cents: slot.cents + delta.revenueCents,
              }
            : slot,
        )
      : [
          ...payments,
          { method, tickets: delta.tickets, cents: delta.revenueCents },
        ];
  }
  const next = {
    tickets: totals.tickets + delta.tickets,
    revenueCents: totals.revenueCents + delta.revenueCents,
    invoicedCents: totals.invoicedCents + delta.invoicedCents,
    salesCents: totals.salesCents + delta.salesCents,
    discountCents: totals.discountCents + delta.discountCents,
    units: totals.units + delta.units,
    costCents: (totals.costCents ?? 0) + delta.costCents,
    costedRevenueCents:
      (totals.costedRevenueCents ?? 0) + delta.costedRevenueCents,
    hours,
    payments,
  };
  if (existing) {
    await ctx.db.patch(existing._id, next);
  } else {
    await ctx.db.insert("dailyTotals", { orgId, day: delta.day, ...next });
  }

  // rollupDelta already merged duplicate products. Every (period, key)
  // here is distinct, so their read/modify/write cycles are independent.
  const updates = [delta.day, delta.month].flatMap((period) =>
    delta.products.map((bucket) => ({ period, bucket })),
  );
  await mapConcurrent(updates, async ({ period, bucket }) => {
    const row = await ctx.db
      .query("productSales")
      .withIndex("by_org_period_key", (q) =>
        q.eq("orgId", orgId).eq("period", period).eq("key", bucket.key),
      )
      .unique();
    if (row) {
      await ctx.db.patch(row._id, {
        name: bucket.name,
        units: row.units + bucket.units,
        revenueCents: row.revenueCents + bucket.revenueCents,
        tickets: row.tickets + delta.tickets,
        costCents: (row.costCents ?? 0) + bucket.costCents,
        costedRevenueCents:
          (row.costedRevenueCents ?? 0) + bucket.costedRevenueCents,
      });
    } else {
      await ctx.db.insert("productSales", {
        orgId,
        period,
        key: bucket.key,
        barcode: bucket.barcode,
        name: bucket.name,
        units: bucket.units,
        revenueCents: bucket.revenueCents,
        tickets: delta.tickets,
        costCents: bucket.costCents,
        costedRevenueCents: bucket.costedRevenueCents,
      });
    }
  });
}

/** Throws unless the register sent a plausible timezone offset. */
export function assertValidUtcOffset(offset: number): void {
  if (!isValidUtcOffset(offset)) {
    throw new Error("El huso horario de la caja no es válido.");
  }
}

/**
 * Most daily rows a report reads at once: about three years. A longer
 * range is cut at the end and the page says so; the query returns one row
 * more than this as the "there is more" signal.
 */
export const DAILY_TOTALS_LIMIT = 1100;

/** The calling business's daily rollups with `fromDay <= day <= toDay`, oldest first. */
export const listDailyTotals = query({
  args: { fromDay: v.string(), toDay: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    if (!isIsoDate(args.fromDay) || !isIsoDate(args.toDay)) {
      throw new Error("El rango de fechas no es válido.");
    }
    return await ctx.db
      .query("dailyTotals")
      .withIndex("by_org_day", (q) =>
        q.eq("orgId", orgId).gte("day", args.fromDay).lte("day", args.toDay),
      )
      .take(DAILY_TOTALS_LIMIT + 1);
  },
});

/**
 * Most product rows one period returns. A month's row count is the number
 * of distinct products sold in it, well under this for any one register;
 * the page reports a cut list rather than a silent one.
 */
export const PRODUCT_SALES_LIMIT = 8000;

/** Every product sold in one period (`YYYY-MM-DD` or `YYYY-MM`), unordered. */
export const listProductSales = query({
  args: { period: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await ctx.db
      .query("productSales")
      .withIndex("by_org_period", (q) =>
        q.eq("orgId", orgId).eq("period", args.period),
      )
      .take(PRODUCT_SALES_LIMIT + 1);
  },
});

/**
 * Most rows one product's lookup reads: a report range's days
 * (MAX_REPORT_RANGE_DAYS in @arca-sdk/reports) plus the month rows that
 * interleave with them, so a range the page accepts is never cut.
 */
export const PRODUCT_DAYS_LIMIT = 1200;

/**
 * The day rows of one product (its productSales key, the catalog barcode)
 * with `fromDay <= day <= toDay`, oldest first: on which days of a report
 * it sold, and how much. Each is net of that day's returns, so a day with
 * only a return has negative units and no tickets.
 */
export const listProductDays = query({
  args: { key: v.string(), fromDay: v.string(), toDay: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    if (!isIsoDate(args.fromDay) || !isIsoDate(args.toDay)) {
      throw new Error("El rango de fechas no es válido.");
    }
    const rows = await ctx.db
      .query("productSales")
      .withIndex("by_org_key_period", (q) =>
        q
          .eq("orgId", orgId)
          .eq("key", args.key)
          .gte("period", args.fromDay)
          .lte("period", args.toDay),
      )
      .take(PRODUCT_DAYS_LIMIT);
    // A month key ("2026-10") sorts among the days of the range; only the
    // days are wanted.
    return rows.filter((row) => isIsoDate(row.period));
  },
});

/**
 * Products with stock on hand that sold at some point but not since
 * `before`, oldest sale first: money sitting on the shelf. Products that
 * never sold since `lastSoldAt` exists are not listed — on a freshly
 * imported catalog that would be every product, and a filter across all of
 * them is exactly the scan Convex queries cannot afford.
 */
export const listStaleStock = query({
  args: { before: v.number(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await ctx.db
      .query("products")
      .withIndex("by_org_lastSoldAt", (q) =>
        q.eq("orgId", orgId).gte("lastSoldAt", 0).lt("lastSoldAt", args.before),
      )
      .filter((q) =>
        q.and(
          q.eq(q.field("deletedAt"), undefined),
          q.gt(q.field("stockQuantity"), 0),
        ),
      )
      // The index does not know about stock or removal, so a page may have
      // to read past many products the filter rejects; the cap makes Convex
      // split the page instead of running into its per-query scan limit.
      .paginate({
        ...args.paginationOpts,
        maximumRowsRead: Math.min(
          args.paginationOpts.maximumRowsRead ?? STALE_STOCK_MAX_ROWS_READ,
          STALE_STOCK_MAX_ROWS_READ,
        ),
      });
  },
});

/** Most products one stale-stock page may read before the filter (see listStaleStock). */
const STALE_STOCK_MAX_ROWS_READ = 5000;

/* -------------------------------------------------------------------------
 * Backfill. The rollups exist from the deploy that introduced them; the
 * tickets recorded before that are folded in by this internal mutation, run
 * from the CLI:
 *
 *   npx convex run analytics:backfill '{"utcOffsetMinutes": -180}'
 *
 * A row is counted exactly once: recordInvoice and recordSale stamp
 * `rolledUpAt` on every row they insert, the backfill only visits rows
 * without the stamp and stamps them as it goes, so running it again (or a
 * second run started by mistake while one is in flight — Convex serializes
 * the conflicting writes) never double-counts. `utcOffsetMinutes` is the
 * register's timezone (-180 for Argentina). Both tables are walked a few
 * tickets at a time by transactions that reschedule themselves. Besides the rollups, every product sold gets
 * its `lastSoldAt` stamp, so the stale stock list starts from the real
 * history rather than from the deploy.
 * ------------------------------------------------------------------------- */

/**
 * Lines per backfill transaction, the unit the transaction's reads scale
 * with: every distinct product on a ticket costs three index reads (one per
 * rollup period, plus the lastSoldAt stamp), and a Convex mutation may read
 * at most a few thousand index ranges. A transaction takes whole tickets
 * until it has this many lines (always at least one ticket): about 900
 * reads for a full budget of distinct products, well inside the limit even
 * for a single ticket several times this long.
 */
const BACKFILL_LINE_BUDGET = 300;

/** Most tickets one transaction looks at; a page of short tickets stops here. */
const BACKFILL_PAGE = 50;

const backfillArgs = {
  utcOffsetMinutes: v.number(),
  table: v.optional(v.union(v.literal("invoices"), v.literal("sales"))),
};

/** The rollup view of a historical invoice; undefined for a rejected attempt, which adds nothing. */
function ticketOfInvoice(
  row: Doc<"invoices">,
  utcOffsetMinutes: number,
): RollupTicket | undefined {
  if (row.status !== "approved") return undefined;
  return {
    createdAt: row.createdAt,
    utcOffsetMinutes,
    // Rows recorded before line detail existed still count their total.
    items: row.items ?? [],
    totalCents: Math.round(row.amount * 100),
    invoiced: true,
    paymentMethod: row.paymentMethod,
  };
}

/** The rollup view of a historical sale (or devolución; the caller picks the sign). */
function ticketOfSale(row: Doc<"sales">, utcOffsetMinutes: number): RollupTicket {
  return {
    createdAt: row.createdAt,
    utcOffsetMinutes,
    items: row.items,
    totalCents: row.totalCents,
    invoiced: false,
    paymentMethod: row.paymentMethod,
  };
}

/**
 * Moves `lastSoldAt` forward on every catalog product of a historical
 * ticket (the live path does this inside consumeStock, which the backfill
 * must not call: the stock was already consumed when the ticket was
 * recorded). Only ever moves the stamp forward, so revisiting a ticket is
 * harmless.
 */
async function stampLastSold(
  ctx: MutationCtx,
  orgId: string,
  ticket: RollupTicket,
): Promise<void> {
  for (const item of ticket.items) {
    if (item.custom) continue;
    const product = await productForBarcode(
      ctx,
      orgId,
      item.productBarcode ?? item.barcode,
    );
    if (product && (product.lastSoldAt ?? 0) < ticket.createdAt) {
      await ctx.db.patch(product._id, { lastSoldAt: ticket.createdAt });
    }
  }
}

export const backfill = internalMutation({
  args: backfillArgs,
  handler: async (ctx, args) => {
    assertValidUtcOffset(args.utcOffsetMinutes);
    const table = args.table ?? "invoices";
    // No cursor: every transaction stamps the rows it counted, so the
    // index of unstamped rows is the queue itself and each run starts at
    // its head. Index-backed, so a rerun over a table where nearly every
    // row is already stamped reads only the unstamped ones instead of
    // scanning (and being charged for) every row a filter would reject.
    const rows = await ctx.db
      .query(table)
      .withIndex("by_rolledUpAt", (q) => q.eq("rolledUpAt", undefined))
      .take(BACKFILL_PAGE);

    const now = Date.now();
    let lines = 0;
    let processed = 0;
    for (const row of rows) {
      // Invoices recorded before line detail existed have no items.
      const lineCount = row.items?.length ?? 0;
      // Whole tickets only, and always the first one: a ticket longer than
      // the whole budget still goes through, alone.
      if (processed > 0 && lines + lineCount > BACKFILL_LINE_BUDGET) break;
      const ticket =
        table === "invoices"
          ? ticketOfInvoice(row as Doc<"invoices">, args.utcOffsetMinutes)
          : ticketOfSale(row as Doc<"sales">, args.utcOffsetMinutes);
      // A return (an NC, a devolución) comes out of the rollups instead of
      // going in, and never sold anything. Returns are always stamped on
      // insert, so the backfill only meets one if the stamp was cleared by
      // hand to rebuild the rollups.
      const isReturn =
        table === "invoices"
          ? isCreditNoteType((row as Doc<"invoices">).voucherType)
          : (row as Doc<"sales">).returnedSaleId !== undefined ||
            (row as Doc<"sales">).returnWithoutTicket === true;
      if (ticket && isReturn) {
        await applyRollups(ctx, row.orgId, ticket, -1, {
          countTicket: false,
          // As when it was recorded: lost unless it says it was restocked.
          goodsLost: row.restocked !== true,
        });
      } else if (ticket) {
        await applyRollups(ctx, row.orgId, ticket);
        await stampLastSold(ctx, row.orgId, ticket);
      }
      // Stamped in the same transaction as the rollup writes, so a ticket
      // is either counted and marked or neither.
      await ctx.db.patch(row._id, { rolledUpAt: now });
      lines += lineCount;
      processed += 1;
    }

    const done = rows.length === 0;
    if (!done) {
      await ctx.scheduler.runAfter(0, internal.analytics.backfill, {
        utcOffsetMinutes: args.utcOffsetMinutes,
        table,
      });
    } else if (table === "invoices") {
      await ctx.scheduler.runAfter(0, internal.analytics.backfill, {
        utcOffsetMinutes: args.utcOffsetMinutes,
        table: "sales",
      });
    }
    return { table, processed, done };
  },
});
