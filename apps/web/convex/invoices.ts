import { v } from "convex/values";
import { recordsVoucherOfAnotherOperation } from "@arca-sdk/core/invoice";
import { requireUserId } from "./auth";
import { configForUser } from "./config";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { environmentValidator, paymentInfoValidator } from "./schema";
import { linkChargeToInvoice } from "./terminalPayments";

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
    operationId: v.optional(v.string()),
    /** How the customer paid, when an integrated terminal charged it. */
    payment: v.optional(paymentInfoValidator),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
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
    const invoiceId = await ctx.db.insert("invoices", { userId, ...args });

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
      // A charge paid on a terminal under this key was waiting on this
      // voucher: it is linked here, in the same transaction.
      await linkChargeToInvoice(ctx, userId, args.operationId, {
        invoiceId,
        invoiceStatus: args.status,
      });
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
      const token = nextClaimToken(existing.claimedAt);
      await ctx.db.patch(existing._id, { status: "pending", claimedAt: token });
      return existing.attempt
        ? { state: "claimed" as const, token, priorAttempt: existing.attempt }
        : { state: "claimed" as const, token };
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
    await ctx.db.patch(existing._id, { attempt: args.attempt });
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
    const creditNote = await ctx.db
      .query("invoices")
      .withIndex("by_user_annuls", (q) =>
        q.eq("userId", userId).eq("annulsId", args.id),
      )
      // Rejected NC attempts don't annul anything and must not block a retry.
      .filter((q) => q.eq(q.field("status"), "approved"))
      .first();
    return { invoice, creditNoteId: creditNote?._id ?? null };
  },
});

/** The calling user's latest 20 invoices, newest first. */
export const listInvoices = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await ctx.db
      .query("invoices")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(20);
  },
});
