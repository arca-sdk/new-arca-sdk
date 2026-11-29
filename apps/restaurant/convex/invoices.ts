import { ConvexError, v } from "convex/values";
import {
  isCreditNoteType,
  recordsVoucherOfAnotherOperation,
} from "@arca-sdk/core/invoice";
import { requireCashier } from "./auth";
import { configForOrg } from "./config";
import { invoiceableOrder } from "./orders";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { environmentValidator, invoiceItemValidator } from "./schema";
import type { Doc } from "./_generated/dataModel";

const detailValidator = v.array(v.object({ code: v.number(), msg: v.string() }));

/** The invoiceOperations row for one (restaurant, operationId), if any. */
function operationByKey(ctx: MutationCtx, orgId: string, operationId: string) {
  return ctx.db
    .query("invoiceOperations")
    .withIndex("by_org_operation", (q) =>
      q.eq("orgId", orgId).eq("operationId", operationId),
    )
    .unique();
}

/**
 * Persists the outcome of a FECAESolicitar call for the calling restaurant.
 * Approved and rejected attempts are both recorded — the emission history has
 * to show what ARCA turned down, not only what it authorized.
 */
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
    netAmount: v.optional(v.number()),
    ivaAmount: v.optional(v.number()),
    receptorDocTipo: v.optional(v.number()),
    receptorDocNro: v.optional(v.number()),
    receptorCondicionIVAId: v.optional(v.number()),
    globalDiscountPercent: v.optional(v.number()),
    /** The order behind the invoice; its lines travel denormalized in `items`. */
    orderId: v.optional(v.id("orders")),
    items: v.optional(v.array(invoiceItemValidator)),
    observations: v.optional(detailValidator),
    errors: v.optional(detailValidator),
    /**
     * The claim the factura was emitted under (see invoiceOperations), which
     * this resolves. Absent from server code deployed before claims existed.
     */
    operationId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    // A claim taken over for reconciliation can be resolved twice: the
    // stalled request may still land after the retry recorded the voucher.
    // The approved voucher stands — nothing is written for the latecomer,
    // whether it brings the same voucher again or a rejection.
    if (args.operationId) {
      const operation = await operationByKey(ctx, orgId, args.operationId);
      const recorded =
        operation?.status === "recorded" && operation.invoiceId
          ? await ctx.db.get(operation.invoiceId)
          : null;
      if (recorded?.status === "approved") return recorded._id;
    }
    let order: Doc<"orders"> | null = null;
    if (args.orderId !== undefined) {
      order = await ctx.db.get(args.orderId);
      if (!order || order.orgId !== orgId) {
        throw new Error("Comanda inexistente.");
      }
    }
    // A factura for a comanda already settled (its retry, or one issued
    // afterwards): the comanda must still be without its factura and the
    // factura for exactly what the table paid. Failing the check after ARCA
    // answered leaves the claim pending: loud, and the retry reconciles the
    // voucher instead of emitting another. On an open comanda the factura
    // is the one settleTable is emitting, and closeOrder links it.
    const settled = order?.status === "closed" ? order : null;
    if (settled && args.status === "approved") {
      const invoiceable = await invoiceableOrder(ctx, orgId, settled._id);
      if (
        isCreditNoteType(args.voucherType) ||
        !invoiceable ||
        Math.round(args.amount * 100) !== invoiceable.totalCents
      ) {
        throw new Error("Esa comanda no admite esta factura.");
      }
    }
    const invoiceId = await ctx.db.insert("invoices", { orgId, ...args });

    if (settled) {
      if (args.status === "approved") {
        await ctx.db.patch(settled._id, { invoiceId, pendingInvoice: undefined });
      } else if (settled.pendingInvoice?.operationId === args.operationId) {
        // ARCA's answer is in: a rejection settles a pending factura too,
        // and the comanda goes back to being settled without one.
        await ctx.db.patch(settled._id, { pendingInvoice: undefined });
      }
    }

    // Same transaction as the insert, so the claim can never say "recorded"
    // without the invoice row existing (or stay pending after it exists).
    if (args.operationId) {
      const operation = await operationByKey(ctx, orgId, args.operationId);
      if (operation) {
        await ctx.db.patch(operation._id, { status: "recorded", invoiceId });
      } else {
        await ctx.db.insert("invoiceOperations", {
          orgId,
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

/** The restaurant's latest 20 invoices, newest first. Cashier-only. */
export const listInvoices = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireCashier(ctx);
    return await ctx.db
      .query("invoices")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      .take(20);
  },
});

/* -------------------------------------------------------------------------
 * The idempotency claim of one factura (see invoiceOperations in the
 * schema). The same functions as apps/pos and apps/web, scoped by the
 * restaurant: the server runs the emission under them with
 * underEmissionClaim (@arca-sdk/core).
 * ------------------------------------------------------------------------- */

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
 * Atomically claims an operation id before the server talks to WSFE.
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
 * ConvexError, so the text reaches the cashier) and stays as it was.
 */
export const claimOperation = mutation({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const existing = await operationByKey(ctx, orgId, args.operationId);
    if (!existing) {
      const token = Date.now();
      await ctx.db.insert("invoiceOperations", {
        orgId,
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
      const config = await configForOrg(ctx, orgId);
      if (
        config &&
        environment !== undefined &&
        cuit !== undefined &&
        (config.environment !== environment || config.cuit !== cuit)
      ) {
        throw new ConvexError(
          `Esta factura se le pidió a ARCA con el CUIT ${cuit} en ` +
            `${environment === "production" ? "producción" : "homologación"} y no se supo ` +
            "si quedó autorizada. Volvé a esa configuración para reintentarla.",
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
 * for its own: ARCA only tells the receiver and the total, and a comanda of
 * the same amount emitted while this one was unresolved took that number.
 * The operation's own row does not count (a stalled request of the same
 * operation may have recorded it meanwhile; recordInvoice settles that).
 * Rows recorded before claims existed carry no operation id and count as
 * another operation's.
 */
export const isVoucherRecordedElsewhere = query({
  args: {
    operationId: v.string(),
    pointOfSale: v.number(),
    voucherType: v.number(),
    voucherNumber: v.number(),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    // Numbers restart per issuer and environment; the voucher in question
    // is one of the configured issuer's, which is who is emitting.
    const config = await configForOrg(ctx, orgId);
    if (!config) return false;
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_org_voucher", (q) =>
        q
          .eq("orgId", orgId)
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
    const { orgId } = await requireCashier(ctx);
    const existing = await operationByKey(ctx, orgId, args.operationId);
    if (
      !existing ||
      existing.status !== "pending" ||
      existing.claimedAt !== args.token
    ) {
      throw new Error("La operación ya no está en curso.");
    }
    // The issuer goes with it (see claimOperation): the configured one, who
    // is the one emitting.
    const config = await configForOrg(ctx, orgId);
    await ctx.db.patch(existing._id, {
      attempt: config
        ? { ...args.attempt, environment: config.environment, cuit: config.cuit }
        : args.attempt,
    });
  },
});

/**
 * Lets go of a pending claim after a failure that left it unresolved, so the
 * cashier can retry. If no voucher was ever requested under it (validation,
 * correlativity lookup) the claim is simply freed. Once one was, ARCA may
 * have authorized it: the claim is kept as "ambiguous" with that voucher, and
 * the retry reconciles it before emitting. The server deliberately does not
 * call this once it has ARCA's answer: from there only recordInvoice may
 * resolve the claim.
 */
export const releaseOperation = mutation({
  args: { operationId: v.string(), token: v.number() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const existing = await operationByKey(ctx, orgId, args.operationId);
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
