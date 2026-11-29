import { ConvexError, v } from "convex/values";
import {
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  isCreditNoteType,
  recordsVoucherOfAnotherOperation,
} from "@arca-sdk/core/invoice";
import { resolveUtcOffset, rollUpInvoice, rollUpSale } from "./analytics";
import { requireUserId } from "./auth";
import { configForUser } from "./config";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { environmentValidator } from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

/** The invoiceOperations row for one (user, operationId), if any. */
function operationByKey(ctx: MutationCtx, userId: string, operationId: string) {
  return ctx.db
    .query("invoiceOperations")
    .withIndex("by_user_operation", (q) =>
      q.eq("userId", userId).eq("operationId", operationId),
    )
    .unique();
}

/**
 * A sale a factura may still be issued for: the caller's, and not invoiced
 * yet. The web app records no devoluciones, so nothing else closes a ticket
 * to its factura.
 */
export async function invoiceableSale(
  ctx: QueryCtx,
  userId: string,
  id: Id<"sales">,
): Promise<Doc<"sales"> | null> {
  const row = await ctx.db.get(id);
  if (!row || row.userId !== userId || row.invoiceId !== undefined) {
    return null;
  }
  return row;
}

/** Persists the outcome of a FECAESolicitar call for the calling user. */
export const recordInvoice = mutation({
  args: {
    createdAt: v.number(),
    environment: environmentValidator,
    cuit: v.number(),
    pointOfSale: v.number(),
    voucherType: v.number(),
    voucherNumber: v.number(),
    amount: v.number(),
    currency: v.string(),
    status: v.union(v.literal("approved"), v.literal("rejected")),
    cae: v.optional(v.string()),
    caeExpiration: v.optional(v.string()),
    /** ImpNeto in pesos; only set for A/B (C has no IVA breakdown). */
    netAmount: v.optional(v.number()),
    /** ImpIVA in pesos; only set for A/B. */
    ivaAmount: v.optional(v.number()),
    /** DocTipo of the identified receptor; absent = 99 (sin identificar). */
    receptorDocTipo: v.optional(v.number()),
    /** DocNro of the identified receptor; absent = 0. */
    receptorDocNro: v.optional(v.number()),
    /** CondicionIVAReceptorId as sent to WSFE; absent = 5 (consumidor final). */
    receptorCondicionIVAId: v.optional(v.number()),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
    /** Notas de crédito: the invoice this row annuls (CbtesAsoc reference). */
    annulsId: v.optional(v.id("invoices")),
    /** Facturas for a ticket first recorded without one: that sale (see the schema). */
    saleId: v.optional(v.id("sales")),
    operationId: v.optional(v.string()),
    /**
     * The browser's timezone offset, which decides the rollup day (see
     * localUtcOffsetMinutes). Optional because server code deployed before
     * it existed may still be calling; absent → Argentina's.
     */
    utcOffsetMinutes: v.optional(v.number()),
  },
  handler: async (ctx, { utcOffsetMinutes, ...args }) => {
    const userId = await requireUserId(ctx);
    const offset = resolveUtcOffset(utcOffsetMinutes);
    // A claim taken over for reconciliation can be resolved twice: the
    // stalled request may still land after the retry recorded the voucher.
    // The approved voucher stands — nothing is written for the latecomer,
    // whether it brings the same voucher again or a rejection.
    if (args.operationId) {
      const operation = await operationByKey(ctx, userId, args.operationId);
      const recorded =
        operation?.status === "recorded" && operation.invoiceId
          ? await ctx.db.get(operation.invoiceId)
          : null;
      if (recorded?.status === "approved") return recorded._id;
    }
    // A factura for a ticket first recorded without one: the sale must be
    // the caller's and still without its factura, and the factura must be
    // for exactly what the ticket charged. Failing the check after ARCA
    // answered leaves the claim pending: loud, and the retry reconciles the
    // voucher instead of emitting another.
    let sale: Doc<"sales"> | null = null;
    let saleId = args.saleId;
    if (
      saleId === undefined &&
      args.operationId &&
      args.annulsId === undefined &&
      !isCreditNoteType(args.voucherType)
    ) {
      // A request that stalled past its claim's takeover may have saved the
      // sale as a ticket waiting on this very factura after the request
      // recording it looked for one. The factura is that ticket's.
      const operationId = args.operationId;
      const waiting = await ctx.db
        .query("sales")
        .withIndex("by_user_operation", (q) =>
          q.eq("userId", userId).eq("operationId", operationId),
        )
        .first();
      if (
        waiting?.pendingInvoice?.operationId === operationId &&
        waiting.invoiceId === undefined &&
        waiting.totalCents === Math.round(args.amount * 100)
      ) {
        saleId = waiting._id;
      }
    }
    if (saleId !== undefined) {
      if (args.annulsId !== undefined || isCreditNoteType(args.voucherType)) {
        throw new Error("Una nota de crédito no factura una venta.");
      }
      sale = await invoiceableSale(ctx, userId, saleId);
      if (
        args.status === "approved" &&
        (!sale || Math.round(args.amount * 100) !== sale.totalCents)
      ) {
        throw new Error("Esa venta no admite esta factura.");
      }
    }
    // rolledUpAt marks the row as counted whether or not it adds anything
    // (a rejected attempt adds nothing), so the backfill skips it.
    const invoiceId = await ctx.db.insert("invoices", {
      userId,
      ...args,
      saleId,
      rolledUpAt: Date.now(),
    });
    await rollUpInvoice(ctx, userId, args, offset);
    if (sale) {
      if (args.status === "approved") {
        // The sale sits in the rollups as a ticket without invoice: it is
        // taken out of them, and the factura counted above takes its place
        // (on the factura's day, the one the IVA books go by). It comes
        // out of the day and hour it was counted in; a sale recorded before
        // its timezone was kept is taken to be in this request's. One the
        // backfill has not reached was never counted: it is stamped here so
        // the backfill does not add it once its factura stands for it.
        if (sale.rolledUpAt !== undefined) {
          await rollUpSale(
            ctx,
            userId,
            sale,
            sale.rolledUpUtcOffsetMinutes ?? offset,
            -1,
          );
        }
        await ctx.db.patch(sale._id, {
          invoiceId,
          pendingInvoice: undefined,
          rolledUpAt: sale.rolledUpAt ?? Date.now(),
        });
      } else if (sale.pendingInvoice?.operationId === args.operationId) {
        // ARCA's answer is in: a rejection settles a pending factura too,
        // and the sale goes back to being a plain ticket to invoice.
        await ctx.db.patch(sale._id, { pendingInvoice: undefined });
      }
    }

    // Same transaction as the insert, so the claim can never say "recorded"
    // without the invoice row existing (or stay pending after it exists).
    if (args.operationId) {
      const operation = await operationByKey(ctx, userId, args.operationId);
      if (operation) {
        await ctx.db.patch(operation._id, { status: "recorded", invoiceId });
      } else {
        await ctx.db.insert("invoiceOperations", {
          userId,
          operationId: args.operationId,
          status: "recorded",
          claimedAt: args.createdAt,
          invoiceId,
        });
      }
    }

    return invoiceId;
  },
});

/**
 * How long a pending claim is taken for a request still in flight. Past it
 * the request is presumed dead (a crash, a lost connection) and a retry may
 * take the claim over to reconcile what it left behind.
 */
const IN_FLIGHT_MS = 2 * 60 * 1000;

/**
 * The token of a claim that replaces another: its `claimedAt`, which every
 * claim re-stamps, kept strictly increasing so two claims of one operation
 * never share it. A request holds its claim only while the row still carries
 * its token; one that stalled past a takeover is refused when it wakes up.
 */
function nextClaimToken(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

const attemptValidator = v.object({
  pointOfSale: v.number(),
  voucherType: v.number(),
  voucherNumber: v.number(),
});

/**
 * Atomically claims an operation id before createInvoice talks to WSFE.
 * Exactly one of three outcomes, decided inside one Convex transaction:
 *
 * - "claimed": the caller may ask ARCA for a CAE. Either no live claim
 *   existed (or the recorded attempt was rejected, which never replays), or
 *   the previous request ended without learning ARCA's answer — then
 *   `priorAttempt` is the voucher it asked for, which the caller must look
 *   up at ARCA before emitting another (see emitVoucher).
 * - "pending": another request already claimed this id and may still be in
 *   flight — the caller must NOT ask ARCA.
 * - "recorded" + the approved invoice: a previous attempt already got this
 *   factura authorized; the caller returns it instead of emitting a second.
 *
 * A prior attempt is only handed back to the issuer that made it. Voucher
 * numbers restart per CUIT and environment, so after a change of either the
 * lookup would ask about another series: it could miss the voucher ARCA
 * authorized and emit a second one. The claim is refused instead (a
 * ConvexError, so the text reaches the user) and stays as it was.
 */
export const claimOperation = mutation({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await operationByKey(ctx, userId, args.operationId);
    if (!existing) {
      const token = Date.now();
      await ctx.db.insert("invoiceOperations", {
        userId,
        operationId: args.operationId,
        status: "pending",
        claimedAt: token,
      });
      return { state: "claimed" as const, token };
    }
    if (existing.status === "pending" || existing.status === "ambiguous") {
      const abandoned =
        existing.status === "ambiguous" ||
        Date.now() - existing.claimedAt > IN_FLIGHT_MS;
      if (!abandoned) return { state: "pending" as const };
      // Taken over. The attempt is noted before FECAESolicitar is sent, so
      // a claim without one never reached ARCA and the retry runs fresh.
      if (!existing.attempt) {
        const token = nextClaimToken(existing.claimedAt);
        await ctx.db.patch(existing._id, { status: "pending", claimedAt: token });
        return { state: "claimed" as const, token };
      }
      const { environment, cuit, ...priorAttempt } = existing.attempt;
      const config = await configForUser(ctx, userId);
      if (
        config &&
        environment !== undefined &&
        cuit !== undefined &&
        (config.environment !== environment || config.cuit !== cuit)
      ) {
        throw new ConvexError(
          `Este comprobante se le pidió a ARCA con el CUIT ${cuit} en ` +
            `${environment === "production" ? "producción" : "homologación"} y no se supo ` +
            "si quedó autorizado. Volvé a esa configuración para reintentarlo.",
        );
      }
      const token = nextClaimToken(existing.claimedAt);
      await ctx.db.patch(existing._id, { status: "pending", claimedAt: token });
      return { state: "claimed" as const, token, priorAttempt };
    }
    const invoice = existing.invoiceId
      ? await ctx.db.get(existing.invoiceId)
      : null;
    if (invoice && invoice.status === "approved") {
      return { state: "recorded" as const, invoice };
    }
    // The recorded attempt was rejected: re-claim so the retry is fresh.
    const token = nextClaimToken(existing.claimedAt);
    await ctx.db.patch(existing._id, {
      status: "pending",
      claimedAt: token,
      attempt: undefined,
    });
    return { state: "claimed" as const, token };
  },
});

/**
 * Whether an approved voucher with this number is already recorded for
 * another operation. A retry asks before taking a voucher it found at ARCA
 * for its own: ARCA only tells the receiver and the total, and a sale of
 * the same amount emitted while this one was unresolved took that number.
 * The operation's own row does not count (a stalled request of the same
 * operation may have recorded it meanwhile; recordInvoice settles that).
 */
export const isVoucherRecordedElsewhere = query({
  args: {
    operationId: v.string(),
    pointOfSale: v.number(),
    voucherType: v.number(),
    voucherNumber: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    // Numbers restart per issuer and environment; the voucher in question
    // is one of the configured issuer's, which is who is emitting.
    const config = await configForUser(ctx, userId);
    if (!config) return false;
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_user_voucher", (q) =>
        q
          .eq("userId", userId)
          .eq("voucherType", args.voucherType)
          .eq("voucherNumber", args.voucherNumber),
      )
      .collect();
    const { operationId, ...voucher } = args;
    return rows.some((row) =>
      recordsVoucherOfAnotherOperation(
        row,
        { ...voucher, environment: config.environment, cuit: config.cuit },
        operationId,
      ),
    );
  },
});

/**
 * Notes on the claim the voucher FECAESolicitar is about to be asked for.
 * It runs BEFORE the request is sent, so whatever happens to the answer the
 * claim knows which voucher to look up at ARCA.
 */
export const noteOperationAttempt = mutation({
  args: {
    operationId: v.string(),
    /** The claim the caller holds (see nextClaimToken). */
    token: v.number(),
    attempt: attemptValidator,
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await operationByKey(ctx, userId, args.operationId);
    if (
      !existing ||
      existing.status !== "pending" ||
      existing.claimedAt !== args.token
    ) {
      throw new Error("La operación ya no está en curso.");
    }
    // The issuer goes with it (see claimOperation): the configured one, who
    // is the one emitting.
    const config = await configForUser(ctx, userId);
    await ctx.db.patch(existing._id, {
      attempt: config
        ? { ...args.attempt, environment: config.environment, cuit: config.cuit }
        : args.attempt,
    });
  },
});

/**
 * Lets go of a pending claim after a failure that left it unresolved, so the
 * user can retry. If no voucher was ever requested under it (validation,
 * correlativity lookup) the claim is simply freed. Once one was, ARCA may
 * have authorized it: the claim is kept as "ambiguous" with that voucher, and
 * the retry reconciles it before emitting. createInvoice deliberately does
 * not call this once it has ARCA's answer: from there only recordInvoice may
 * resolve the claim.
 */
export const releaseOperation = mutation({
  args: { operationId: v.string(), token: v.number() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await operationByKey(ctx, userId, args.operationId);
    // A claim taken over meanwhile is its new holder's to let go.
    if (
      !existing ||
      existing.status !== "pending" ||
      existing.claimedAt !== args.token
    ) {
      return;
    }
    if (existing.attempt) {
      await ctx.db.patch(existing._id, { status: "ambiguous" });
    } else {
      await ctx.db.delete(existing._id);
    }
  },
});

/** The approved nota de crédito that annuls one invoice, if any. */
function approvedCreditNoteOf(
  ctx: QueryCtx,
  userId: string,
  invoiceId: Id<"invoices">,
) {
  return (
    ctx.db
      .query("invoices")
      .withIndex("by_user_annuls", (q) =>
        q.eq("userId", userId).eq("annulsId", invoiceId),
      )
      // Rejected NC attempts don't annul anything and must not block a retry.
      .filter((q) => q.eq(q.field("status"), "approved"))
      .first()
  );
}

/**
 * One invoice row (scoped to the caller) plus, when an approved nota de
 * crédito already annuls it, that credit note's id.
 */
export const getInvoice = query({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice || invoice.userId !== userId) return null;
    const creditNote = await approvedCreditNoteOf(ctx, userId, args.id);
    return { invoice, creditNoteId: creditNote?._id ?? null };
  },
});

/** A voucher as a list names it and a ticket's "Asociado:" line prints it. */
export interface VoucherRef {
  voucherType: number;
  pointOfSale: number;
  voucherNumber: number;
}

function voucherRef(row: Doc<"invoices">): VoucherRef {
  return {
    voucherType: row.voucherType,
    pointOfSale: row.pointOfSale,
    voucherNumber: row.voucherNumber,
  };
}

/**
 * Attaches to every row its link to a nota de crédito: on a nota, the
 * factura it annuls (`annulled`); on an approved factura, the nota that
 * annuls it (`annulledBy`), so a list stops offering a second one. Either
 * may be on another day than the row, out of reach of the list itself. One
 * read per row, and invoice rows are never edited, so a link can't go
 * stale.
 */
async function withCreditNoteLinks(
  ctx: QueryCtx,
  userId: string,
  rows: Doc<"invoices">[],
): Promise<
  (Doc<"invoices"> & { annulled?: VoucherRef; annulledBy?: VoucherRef })[]
> {
  return await Promise.all(
    rows.map(async (row) => {
      if (row.annulsId !== undefined) {
        // recordInvoice takes `annulsId` from its caller, so a row could
        // point at another user's invoice: never describe one.
        const original = await ctx.db.get(row.annulsId);
        return original?.userId === userId
          ? { ...row, annulled: voucherRef(original) }
          : row;
      }
      if (
        row.status !== "approved" ||
        !(row.voucherType in INVOICE_CLASS_BY_VOUCHER_TYPE)
      ) {
        return row;
      }
      const creditNote = await approvedCreditNoteOf(ctx, userId, row._id);
      return creditNote ? { ...row, annulledBy: voucherRef(creditNote) } : row;
    }),
  );
}

/** The calling user's latest 20 invoices, newest first. */
export const listInvoices = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(20);
    return await withCreditNoteLinks(ctx, userId, rows);
  },
});

/**
 * Most rows the history page shows for one day, per table. If a day ever
 * reaches it, the page says the list is cut. The queries fetch one row more
 * than this so the page can tell "exactly the limit" from "cut" without a
 * second query.
 */
export const HISTORY_DAY_LIMIT = 1000;

/**
 * The calling user's invoices with `from <= createdAt < to`, newest first.
 * The history page asks for one calendar day at a time, which keeps the
 * result bounded without paginating two tables that are merged on the
 * client. A query of its own rather than arguments on `listInvoices`, which
 * pages loaded before this one existed still call without any.
 */
export const listInvoicesBetween = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_user_createdAt", (q) =>
        q.eq("userId", userId).gte("createdAt", args.from).lt("createdAt", args.to),
      )
      .order("desc")
      .take(HISTORY_DAY_LIMIT + 1);
    return await withCreditNoteLinks(ctx, userId, rows);
  },
});
