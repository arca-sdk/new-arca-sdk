import { v } from "convex/values";
import { requireUserId } from "./auth";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { environmentValidator, paymentInfoValidator } from "./schema";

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
    }

    return invoiceId;
  },
});

/**
 * Atomically claims an operation id before createInvoice talks to WSFE.
 * Exactly one of three outcomes, decided inside one Convex transaction:
 *
 * - "claimed": no live claim existed (or the recorded attempt was rejected,
 *   which never replays) — the caller may ask ARCA for a CAE.
 * - "pending": another request already claimed this id and its outcome is
 *   unknown — the caller must NOT ask ARCA.
 * - "recorded" + the approved invoice: a previous attempt already got this
 *   factura authorized; the caller returns it instead of emitting a second.
 */
export const claimOperation = mutation({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await operationByKey(ctx, userId, args.operationId);
    if (!existing) {
      await ctx.db.insert("invoiceOperations", {
        userId,
        operationId: args.operationId,
        status: "pending",
        claimedAt: Date.now(),
      });
      return { state: "claimed" as const };
    }
    if (existing.status === "pending") return { state: "pending" as const };
    const invoice = existing.invoiceId
      ? await ctx.db.get(existing.invoiceId)
      : null;
    if (invoice && invoice.status === "approved") {
      return { state: "recorded" as const, invoice };
    }
    // The recorded attempt was rejected: re-claim so the retry is fresh.
    await ctx.db.patch(existing._id, { status: "pending", claimedAt: Date.now() });
    return { state: "claimed" as const };
  },
});

/**
 * Frees a pending claim after a failure that happened BEFORE ARCA answered
 * (validation, correlativity lookup, transport error on the way out), so the
 * user can retry. createInvoice deliberately does not call this once
 * FECAESolicitar has responded: from there only recordInvoice may resolve
 * the claim, and if it can't, the claim keeps blocking retries.
 */
export const releaseOperation = mutation({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await operationByKey(ctx, userId, args.operationId);
    if (existing && existing.status === "pending") {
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
