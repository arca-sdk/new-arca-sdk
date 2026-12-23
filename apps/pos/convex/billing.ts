import { ExpectedActionError, reportFailure } from "@arca-sdk/telemetry/convex";
import { reportedAction, reportedInternalAction } from "./reportedActions";
import { v, type Infer } from "convex/values";
import {
  isKnownRebillStatus,
  paidMonthEndsAt,
  statusFromRebill,
  subscriptionAccess,
  trialEndsAt,
} from "../src/lib/subscription";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireAdminOrgId, requireOrg, requireOrgId } from "./auth";
import {
  billingSnapshot,
  cancelSubscription,
  checkoutPayments,
  createCardUpdateLink,
  createPaymentLink,
  deletePaymentLink,
  endSubscription,
  requireEnv,
  withLatestPayment,
} from "./rebill";

/** Convex exposes deployment env vars on `process.env`, without Node's types. */
declare const process: { env: Record<string, string | undefined> };

/**
 * The subscription of each business to the POS, billed by Rebill.
 *
 * Checkout returns, notifications and the daily job all lead to
 * syncSubscription. Only Rebill's API can confirm the state we store.
 */

async function subscriptionOf(ctx: QueryCtx, orgId: string) {
  return await ctx.db
    .query("subscriptions")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .unique();
}

/**
 * The business's row, created with its free trial the first time anyone
 * asks: there is no moment a business is "created" in Convex (Clerk owns
 * that), so the trial starts with its first visit.
 */
async function ensureSubscription(
  ctx: MutationCtx,
  orgId: string,
): Promise<Doc<"subscriptions">> {
  const existing = await subscriptionOf(ctx, orgId);
  if (existing) return existing;
  const id = await ctx.db.insert("subscriptions", {
    orgId,
    status: "trialing",
    trialEndsAt: trialEndsAt(Date.now()),
  });
  return (await ctx.db.get(id))!;
}

/**
 * Stops a business that is not paid up from ringing up anything new. Called
 * by the mutations that start a sale, after their idempotency lookup, so the
 * retry of something already recorded still gets its answer.
 *
 * Never call it from `invoices.recordInvoice`: by then ARCA has issued the
 * CAE, and a factura that exists must be stored whatever the business owes.
 */
export async function requireSubscription(ctx: MutationCtx, orgId: string): Promise<void> {
  const row = await ensureSubscription(ctx, orgId);
  if (!subscriptionAccess(row, Date.now()).allowed) {
    throw new Error(
      "La suscripción del negocio está vencida. Un administrador puede renovarla en Suscripción.",
    );
  }
}

/**
 * What the billing page and the banners show. The dates are returned rather
 * than the access they add up to: a query result is cached until its data
 * changes, so an access computed here would still say "trial" the day after
 * it ended. The pages run subscriptionAccess against their own clock. `state`
 * is null until the trial has started (see `start`).
 */
export const status = query({
  args: {},
  handler: async (ctx) => {
    const { orgId, role } = await requireOrg(ctx);
    const row = await subscriptionOf(ctx, orgId);
    return {
      isAdmin: role === "admin",
      state: row
        ? {
            complimentary: row.complimentary,
            status: row.status,
            trialEndsAt: row.trialEndsAt,
            paidThrough: row.paidThrough,
          }
        : null,
      /** Whether Rebill still has a subscription that can take another card. */
      canChangeCard:
        row?.rebillSubscriptionId !== undefined &&
        (row.rebillStatus === "active" || row.rebillStatus === "retrying"),
      nextChargeDate: row?.nextChargeDate,
      cardLast4: row?.cardLast4 ?? null,
    };
  },
});

/** Starts the free trial of a business that has none yet. Idempotent. */
export const start = mutation({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    await ensureSubscription(ctx, orgId);
    return null;
  },
});

export const ensureRow = internalMutation({
  args: { orgId: v.string() },
  handler: async (ctx, args) => await ensureSubscription(ctx, args.orgId),
});

export const rowOf = internalQuery({
  args: { orgId: v.string() },
  handler: async (ctx, args) => await subscriptionOf(ctx, args.orgId),
});

/** Retain the link's owner so late payments can still be reconciled. */
async function closeCheckout(ctx: MutationCtx, row: Doc<"subscriptions">, recoverFrom?: number) {
  const deleteLinkIds = new Set(row.rebillDeleteLinkIds);
  if (row.rebillPaymentLinkId) {
    await ctx.db.insert("rebillUsedLinks", {
      linkId: row.rebillPaymentLinkId,
      reference: row.rebillCheckoutReference,
      subscriptionId: row._id,
      recoverFrom,
    });
    deleteLinkIds.add(row.rebillPaymentLinkId);
  }
  return {
    rebillPaymentLinkId: undefined,
    rebillPaymentLinkUrl: undefined,
    rebillCheckoutReference: undefined,
    rebillCheckoutStartedAt: undefined,
    rebillReturnToken: undefined,
    rebillReturnCheckedAt: undefined,
    rebillCheckoutCandidates: undefined,
    rebillUnknownCheckoutIds: undefined,
    rebillDeleteLinkIds: [...deleteLinkIds],
  };
}

/** Deployment operators only. Never restart the trial or silently hide a recurring charge. */
export const setComplimentary = internalMutation({
  args: { orgId: v.string(), enabled: v.boolean() },
  handler: async (ctx, { orgId, enabled }) => {
    const row = await subscriptionOf(ctx, orgId);
    if (!row) throw new Error("No existe una suscripción para ese negocio.");
    if (enabled && (row.status === "active" || row.status === "past_due")) {
      throw new Error("Cancelá primero la suscripción en Rebill para evitar nuevos cobros.");
    }
    const checkout =
      enabled && row.rebillPaymentLinkId
        ? await closeCheckout(ctx, row, row.rebillCheckoutStartedAt ?? row._creationTime)
        : null;
    await ctx.db.patch(row._id, { complimentary: enabled || undefined, ...checkout });
    if (checkout) {
      await ctx.scheduler.runAfter(0, internal.billing.runCleanup, { orgId });
    }
  },
});

function checkoutBlocked(row: Doc<"subscriptions">) {
  return row.complimentary || row.status === "active" || row.rebillStatus === "retrying";
}

const ALREADY_SUBSCRIBED = "El negocio ya tiene una suscripción activa.";

/** Two admins can open checkout while an earlier payment is completing. */
export const setPaymentLink = internalMutation({
  args: {
    orgId: v.string(),
    id: v.string(),
    url: v.string(),
    reference: v.string(),
    returnToken: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<string | null> => {
    const row = await ensureSubscription(ctx, args.orgId);
    const blocked = checkoutBlocked(row);
    if (blocked || row.rebillPaymentLinkUrl) {
      if (row.rebillPaymentLinkId !== args.id) {
        await ctx.db.patch(row._id, {
          rebillDeleteLinkIds: [...new Set([...(row.rebillDeleteLinkIds ?? []), args.id])],
        });
        await ctx.scheduler.runAfter(0, internal.billing.runCleanup, { orgId: args.orgId });
      }
      return blocked ? null : row.rebillPaymentLinkUrl!;
    }
    await ctx.db.patch(row._id, {
      rebillPaymentLinkId: args.id,
      rebillPaymentLinkUrl: args.url,
      rebillCheckoutReference: args.reference,
      rebillCheckoutStartedAt: Date.now(),
      rebillReturnToken: args.returnToken,
      rebillReturnCheckedAt: undefined,
      rebillCheckoutCandidates: [],
      rebillUnknownCheckoutIds: undefined,
    });
    return args.url;
  },
});

/**
 * The Rebill checkout where the owner subscribes the business. The link is
 * the business's own and is kept until it is paid, because the first payment
 * only says which link it came through: that is how it finds this business.
 */
export const createCheckout = reportedAction("billing.createCheckout", {
  args: {},
  handler: async (ctx): Promise<string> => {
    const orgId = await requireAdminOrgId(ctx);
    const row: Doc<"subscriptions"> = await ctx.runMutation(internal.billing.ensureRow, {
      orgId,
    });
    if (checkoutBlocked(row)) throw new ExpectedActionError(ALREADY_SUBSCRIBED);
    if (row.rebillPaymentLinkUrl) return row.rebillPaymentLinkUrl;

    // The callback token is independent of the payment metadata. It can
    // request a lookup, never prove payment or identify the business publicly.
    const returnToken = process.env.APP_URL ? crypto.randomUUID() : undefined;
    const link = await createPaymentLink({
      planId: requireEnv("REBILL_PLAN_ID"),
      returnUrl: returnToken
        ? `${requireEnv("CONVEX_SITE_URL")}/billing/return?token=${returnToken}`
        : undefined,
    });
    const kept: string | null = await ctx.runMutation(internal.billing.setPaymentLink, {
      orgId,
      returnToken,
      ...link,
    });
    if (!kept) throw new ExpectedActionError(ALREADY_SUBSCRIBED);
    return kept;
  },
});

/** A Rebill page where the owner replaces the card the subscription charges. */
export const createCardChange = reportedAction("billing.createCardChange", {
  args: {},
  handler: async (ctx): Promise<string> => {
    const orgId = await requireAdminOrgId(ctx);
    const row: Doc<"subscriptions"> | null = await ctx.runQuery(internal.billing.rowOf, {
      orgId,
    });
    if (row?.complimentary) {
      throw new ExpectedActionError("La suscripción gratuita no requiere tarjeta.");
    }
    if (!row?.rebillSubscriptionId) {
      throw new ExpectedActionError("El negocio todavía no tiene una suscripción.");
    }
    return await createCardUpdateLink(row.rebillSubscriptionId);
  },
});

/** Cancel only the selected subscription. A concurrent replacement needs fresh consent. */
export const cancel = reportedAction("billing.cancel", {
  args: {},
  handler: async (ctx): Promise<null> => {
    const orgId = await requireAdminOrgId(ctx);
    const current = (): Promise<Doc<"subscriptions"> | null> =>
      ctx.runQuery(internal.billing.rowOf, { orgId });
    const row = await current();
    const id = row?.rebillSubscriptionId;
    if (!id) throw new ExpectedActionError("El negocio no tiene una suscripción para cancelar.");
    if (row.status === "cancelled") return null;

    const before = await billingSnapshot(id);
    await ctx.runMutation(internal.billing.applySubscription, { subscription: before });
    if (statusFromRebill(before.status) !== "cancelled") {
      const after = await cancelSubscription(id);
      await ctx.runMutation(internal.billing.applySubscription, { subscription: after });
    }
    const latest = await current();
    if (latest?.rebillSubscriptionId !== id || latest.status !== "cancelled") {
      throw new ExpectedActionError(
        "La suscripción cambió. Revisá el estado actual antes de volver a cancelar.",
      );
    }
    return null;
  },
});

const checkoutValidator = v.object({
  subscriptionId: v.string(),
  linkId: v.string(),
  reference: v.optional(v.string()),
});

const rebillSubscriptionValidator = v.object({
  id: v.string(),
  planId: v.optional(v.string()),
  checkout: v.optional(checkoutValidator),
  status: v.string(),
  statusDetail: v.optional(v.string()),
  updatedAt: v.number(),
  paidThrough: v.optional(v.number()),
  nextChargeDate: v.optional(v.number()),
  cardLast4: v.optional(v.string()),
});

/** What is still to be undone at Rebill for a business (see the schema). */
interface RebillCleanup {
  orgId: string;
  cancelIds: string[];
  deleteLinkIds: string[];
}

function retiredSubscription(ctx: QueryCtx, rebillId: string) {
  return ctx.db
    .query("rebillRetiredSubscriptions")
    .withIndex("by_rebill_id", (q) => q.eq("rebillId", rebillId))
    .unique();
}

/**
 * Competes with applySubscription in one Convex transaction. If a sync
 * already selected this ID, cleanup must stop. Otherwise no later sync can
 * select it, even after a timeout or after cleanupDone clears the queue.
 */
export const claimCancellation = internalMutation({
  args: { orgId: v.string(), cancelId: v.string(), unsettled: v.boolean() },
  handler: async (ctx, { orgId, cancelId, unsettled }) => {
    const row = await subscriptionOf(ctx, orgId);
    if (row?.rebillSubscriptionId === cancelId || !row?.rebillCancelIds?.includes(cancelId)) {
      return false;
    }
    if (await rebillOwner(ctx, cancelId)) return false;
    if (!(await retiredSubscription(ctx, cancelId))) {
      // An unclaimed duplicate can still win. An existing claim, even
      // after a timeout, must finish independently of the payment search.
      const candidate = row.rebillCheckoutCandidates?.includes(cancelId);
      if (
        unsettled &&
        row.rebillPaymentLinkId &&
        (candidate !== false || row.rebillUnknownCheckoutIds?.includes(cancelId))
      ) {
        return { verifyLink: candidate ? row.rebillPaymentLinkId : null };
      }
      await ctx.db.insert("rebillRetiredSubscriptions", { rebillId: cancelId });
    }
    return true;
  },
});

function usedLink(ctx: QueryCtx, linkId: string) {
  return ctx.db
    .query("rebillUsedLinks")
    .withIndex("by_link", (q) => q.eq("linkId", linkId))
    .unique();
}

/** A used link still identifies late duplicates, even after another checkout. */
async function checkoutOwner(
  ctx: QueryCtx,
  linkId: string,
  recovered?: Infer<typeof checkoutValidator>,
) {
  const open = await ctx.db
    .query("subscriptions")
    .withIndex("by_rebill_payment_link", (q) => q.eq("rebillPaymentLinkId", linkId))
    .unique();
  if (open) {
    return !recovered || recovered.reference === open.rebillCheckoutReference ? open : null;
  }
  const used = await usedLink(ctx, linkId);
  if (!used || (recovered && recovered.reference !== used.reference)) return null;
  return ctx.db.get(used.subscriptionId);
}

async function rebillOwner(ctx: QueryCtx, subscriptionId: string, linkId?: string) {
  const existing = await ctx.db
    .query("subscriptions")
    .withIndex("by_rebill_subscription", (q) => q.eq("rebillSubscriptionId", subscriptionId))
    .unique();
  if (!linkId) return existing;
  const checkout = await checkoutOwner(ctx, linkId);
  if (existing && checkout && existing._id !== checkout._id) return null;
  return existing ?? checkout;
}

/**
 * Checkout saves the link before showing it to the owner. A delivery with
 * no local match can belong to another plan in the same Rebill account.
 * Keep its logId for deduplication, even when Rebill is unreachable.
 */
export const checkPendingPayment = internalMutation({
  args: { eventId: v.id("rebillWebhookEvents") },
  handler: async (ctx, { eventId }) => {
    const pending = (await ctx.db.get(eventId))?.pending;
    if (!pending) return false;
    if (await rebillOwner(ctx, pending.rebillSubscriptionId, pending.rebillPaymentLinkId)) {
      return true;
    }
    await ctx.db.patch(eventId, { pending: undefined });
    return false;
  },
});

/** Apply the provider revision and record any cleanup in the same transaction. */
export const applySubscription = internalMutation({
  args: {
    subscription: rebillSubscriptionValidator,
    eventId: v.optional(v.id("rebillWebhookEvents")),
    rebillPaymentLinkId: v.optional(v.string()),
    recovered: v.optional(checkoutValidator),
  },
  handler: async (
    ctx,
    { subscription, rebillPaymentLinkId, eventId, recovered },
  ): Promise<RebillCleanup | null> => {
    let row = await rebillOwner(ctx, subscription.id, rebillPaymentLinkId);
    if (eventId) await ctx.db.patch(eventId, { pending: undefined });
    // A subscription-only notification can carry the same evidence as a
    // payment search. Always revalidate search results after the API calls.
    const checkout = recovered ?? (row ? undefined : subscription.checkout);
    if (checkout) {
      if (
        rebillPaymentLinkId ||
        checkout.subscriptionId !== subscription.id ||
        subscription.planId !== requireEnv("REBILL_PLAN_ID")
      ) {
        return null;
      }
      const latest = subscription.checkout;
      if (
        latest &&
        (latest.linkId !== checkout.linkId || latest.reference !== checkout.reference)
      ) {
        return null;
      }
      // A webhook may have linked this subscription while the search was
      // in flight. For the same owner, let the revision checks below decide.
      const owner = await checkoutOwner(ctx, checkout.linkId, checkout);
      if (row && row._id !== owner?._id) return null;
      row = owner;
      rebillPaymentLinkId = checkout.linkId;
    }
    const status = statusFromRebill(subscription.status);
    const awaitingPayment =
      !status || (status === "active" && subscription.paidThrough === undefined);
    // subscription.created can precede both the first search result and
    // payment.created. Retry only the POS plan while the link is still unknown.
    if (
      !row &&
      awaitingPayment &&
      !rebillPaymentLinkId &&
      subscription.planId &&
      subscription.planId === process.env.REBILL_PLAN_ID
    ) {
      throw new Error("Rebill todavía no confirmó el primer pago.");
    }
    if (!row) return null;

    if (!isKnownRebillStatus(subscription.status)) {
      console.warn(
        `Rebill: estado desconocido "${subscription.status}" en ${subscription.id}; se trata como un cobro fallido.`,
      );
    }
    // Throwing rolls back the event acknowledgement and triggers the sync retry.
    if (awaitingPayment) {
      throw new Error("Rebill todavía no confirmó el pago de la suscripción.");
    }
    // Keep verified failed attempts like signed deliveries. They can retry
    // without link metadata even after another subscription pays first.
    const previous = row.rebillSubscriptionId;
    const cancelIds = new Set(row.rebillCancelIds ?? []);
    const deleteLinkIds = row.rebillDeleteLinkIds ?? [];

    // A read that started before cancellation may arrive after it, or
    // while cleanup is still waiting for Rebill to confirm the cancellation.
    const isCurrent = previous === subscription.id;
    const isSecond = previous !== undefined && !isCurrent;
    const sameRevision = isCurrent && subscription.updatedAt === row.rebillUpdatedAt;
    // Rebill's subscription revision does not version the payment search.
    // On ties keep the most complete paid period, even when cancellation wins.
    const stalePayment =
      sameRevision && (subscription.paidThrough ?? 0) < (row.paidThrough ?? 0);
    if (
      (isCurrent &&
        (row.status === "cancelled" ||
          subscription.updatedAt < (row.rebillUpdatedAt ?? 0) ||
          (stalePayment && status !== "cancelled"))) ||
      (!isCurrent && (await retiredSubscription(ctx, subscription.id)))
    ) {
      // A cancellation may have won the race with a fuller payment search.
      // Merge paid days only, leaving the terminal state and checkout intact.
      if (
        sameRevision &&
        row.status === "cancelled" &&
        (subscription.paidThrough ?? 0) > (row.paidThrough ?? 0)
      ) {
        await ctx.db.patch(row._id, { paidThrough: subscription.paidThrough });
      }
      return { orgId: row.orgId, cancelIds: [...cancelIds], deleteLinkIds };
    }

    // A checkout closed by a complimentary grant can deliver a late payment
    // even though there was never a winning Rebill subscription.
    const closedLink = rebillPaymentLinkId && rebillPaymentLinkId !== row.rebillPaymentLinkId;
    if (
      (!isCurrent && closedLink) ||
      (isSecond &&
        (row.status === "active" ||
          status !== "active" ||
          (subscription.paidThrough ?? 0) <= Date.now() ||
          !rebillPaymentLinkId))
    ) {
      // Adding a known candidate must not classify older, unverified IDs.
      const unknown = new Set(
        row.rebillCheckoutCandidates === undefined
          ? row.rebillCancelIds
          : row.rebillUnknownCheckoutIds,
      );
      unknown.delete(subscription.id);
      cancelIds.add(subscription.id);
      const candidates = new Set(row.rebillCheckoutCandidates);
      if (rebillPaymentLinkId && rebillPaymentLinkId === row.rebillPaymentLinkId) {
        candidates.add(subscription.id);
      }
      await ctx.db.patch(row._id, {
        rebillCancelIds: [...cancelIds],
        rebillCheckoutCandidates: [...candidates],
        rebillUnknownCheckoutIds: unknown.size ? [...unknown] : undefined,
      });
      return { orgId: row.orgId, cancelIds: [...cancelIds], deleteLinkIds };
    }
    if (isSecond) cancelIds.add(previous);
    cancelIds.delete(subscription.id);
    const checkoutPatch =
      status === "active" ? await closeCheckout(ctx, row) : { rebillDeleteLinkIds: deleteLinkIds };

    await ctx.db.patch(row._id, {
      status,
      rebillSubscriptionId: subscription.id,
      rebillStatus: subscription.status,
      rebillStatusDetail: subscription.statusDetail,
      cardLast4: subscription.cardLast4 ?? row.cardLast4,
      rebillUpdatedAt: subscription.updatedAt,
      nextChargeDate: subscription.nextChargeDate,
      paidThrough: stalePayment
        ? row.paidThrough
        : (subscription.paidThrough ?? row.paidThrough),
      ...checkoutPatch,
      rebillCancelIds: [...cancelIds],
      syncedAt: Date.now(),
    });
    return {
      orgId: row.orgId,
      cancelIds: [...cancelIds],
      deleteLinkIds: checkoutPatch.rebillDeleteLinkIds,
    };
  },
});

/** Crosses off one piece of cleanup that Rebill confirmed. */
export const cleanupDone = internalMutation({
  args: {
    orgId: v.string(),
    cancelId: v.optional(v.string()),
    deleteLinkId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await subscriptionOf(ctx, args.orgId);
    if (!row) return;
    if (args.deleteLinkId) {
      const link = await usedLink(ctx, args.deleteLinkId);
      if (link?.recoverFrom !== undefined && link.recoverUntil === undefined) {
        // Allow a full billing cycle for delayed indexing, even after a successful DELETE.
        await ctx.db.patch(link._id, { recoverUntil: paidMonthEndsAt(Date.now()) });
      }
    }
    await ctx.db.patch(row._id, {
      rebillCancelIds: (row.rebillCancelIds ?? []).filter((id) => id !== args.cancelId),
      rebillCheckoutCandidates: row.rebillCheckoutCandidates?.filter(
        (id) => id !== args.cancelId,
      ),
      rebillUnknownCheckoutIds: row.rebillUnknownCheckoutIds?.filter(
        (id) => id !== args.cancelId,
      ),
      rebillDeleteLinkIds: (row.rebillDeleteLinkIds ?? []).filter(
        (id) => id !== args.deleteLinkId,
      ),
    });
  },
});

/** Waits between the attempts of a sync that Rebill did not answer. */
const SYNC_RETRY_MS = [30_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/**
 * Asks Rebill for a subscription and records the answer. The notification
 * that triggered it was already acknowledged (Rebill gives 9 seconds), so a
 * failure here is retried from this side, and the daily cron is the last net.
 */
export const syncSubscription = reportedInternalAction("billing.syncSubscription", {
  args: {
    rebillSubscriptionId: v.string(),
    rebillPaymentLinkId: v.optional(v.string()),
    recovered: v.optional(checkoutValidator),
    eventId: v.optional(v.id("rebillWebhookEvents")),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 0;
    try {
      if (args.eventId) {
        const pending = await ctx.runMutation(internal.billing.checkPendingPayment, {
          eventId: args.eventId,
        });
        if (!pending) return;
      }
      const subscription = await billingSnapshot(args.rebillSubscriptionId);
      const cleanup = await ctx.runMutation(internal.billing.applySubscription, {
        subscription,
        eventId: args.eventId,
        rebillPaymentLinkId: args.rebillPaymentLinkId,
        recovered: args.recovered,
      });
      if (!cleanup) return;
      if (cleanup.cancelIds.length > 0 || cleanup.deleteLinkIds.length > 0) {
        await ctx.scheduler.runAfter(0, internal.billing.runCleanup, { orgId: cleanup.orgId });
      }
    } catch (error) {
      const wait = SYNC_RETRY_MS[attempt];
      console.error(
        `Rebill: no se pudo sincronizar ${args.rebillSubscriptionId} (intento ${attempt + 1}).`,
        error,
      );
      if (wait === undefined) return reportFailure("pos", "billing.syncSubscription.retries");
      await ctx.scheduler.runAfter(wait, internal.billing.syncSubscription, {
        ...args,
        attempt: attempt + 1,
      });
    }
  },
});

/**
 * Undoes at Rebill what a business's row says is pending, crossing each
 * piece off as Rebill confirms it. Its own action, with its own retries,
 * and reading only the row: it must not depend on the sync that queued it
 * going well, because a subscription waiting here to be cancelled keeps
 * charging for as long as that sync keeps failing.
 */
export const runCleanup = reportedInternalAction("billing.runCleanup", {
  args: { orgId: v.string(), attempt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 0;
    const row: Doc<"subscriptions"> | null = await ctx.runQuery(internal.billing.rowOf, {
      orgId: args.orgId,
    });
    if (!row) return;
    // Each piece on its own: one that Rebill refuses must not keep the rest
    // (a subscription still charging, say) waiting behind it.
    const pending: string[] = [];
    const attemptOne = async (label: string, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        pending.push(label);
        console.error(`Rebill: no se pudo ${label} (negocio ${args.orgId}).`, error);
      }
    };
    for (const cancelId of row.rebillCancelIds ?? []) {
      await attemptOne(`cancelar ${cancelId}`, async () => {
        const target = { orgId: args.orgId, cancelId };
        const claimed = await endSubscription(cancelId, async (current) => {
          const claim = await ctx.runMutation(internal.billing.claimCancellation, {
            ...target,
            unsettled:
              current !== null &&
              !["paused", "defaulted", "cancelled", "finished"].includes(current.status),
          });
          if (typeof claim === "boolean") return claim;
          if (current?.status === "active") {
            const cleanup = await ctx.runMutation(internal.billing.applySubscription, {
              subscription: await withLatestPayment(current),
              rebillPaymentLinkId: claim.verifyLink ?? undefined,
            });
            if (cleanup && !cleanup.cancelIds.includes(cancelId)) {
              await ctx.scheduler.runAfter(0, internal.billing.runCleanup, {
                orgId: cleanup.orgId,
              });
              return false;
            }
          }
          throw new Error("El primer pago todavía puede confirmarse.");
        });
        if (claimed) await ctx.runMutation(internal.billing.cleanupDone, target);
      });
    }
    for (const deleteLinkId of row.rebillDeleteLinkIds ?? []) {
      await attemptOne(`borrar el link ${deleteLinkId}`, async () => {
        await deletePaymentLink(deleteLinkId);
        await ctx.runMutation(internal.billing.cleanupDone, {
          orgId: args.orgId,
          deleteLinkId,
        });
      });
    }
    if (pending.length === 0) return;
    const wait = SYNC_RETRY_MS[attempt];
    if (wait === undefined) {
      await reportFailure("pos", "billing.runCleanup.retries");
      console.error(
        `Rebill: limpieza pendiente del negocio ${args.orgId} sin más reintentos; la retoma el cron diario.`,
      );
      return;
    }
    await ctx.scheduler.runAfter(wait, internal.billing.runCleanup, {
      orgId: args.orgId,
      attempt: attempt + 1,
    });
  },
});

/**
 * Records a delivery and, the first time it is seen, schedules the sync of
 * the subscription it names, in one transaction: a delivery is either new
 * and scheduled or a repeat and ignored.
 */
export const receiveNotification = internalMutation({
  args: {
    logId: v.string(),
    event: v.string(),
    subscriptionId: v.optional(v.string()),
    paymentLinkId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const seen = await ctx.db
      .query("rebillWebhookEvents")
      .withIndex("by_log", (q) => q.eq("logId", args.logId))
      .first();
    if (seen) return;
    const { subscriptionId: rebillSubscriptionId, paymentLinkId: rebillPaymentLinkId } = args;
    const pending =
      rebillSubscriptionId && rebillPaymentLinkId
        ? { rebillSubscriptionId, rebillPaymentLinkId }
        : undefined;
    const eventId = await ctx.db.insert("rebillWebhookEvents", {
      logId: args.logId,
      event: args.event,
      pending,
    });
    if (rebillSubscriptionId) {
      await ctx.scheduler.runAfter(0, internal.billing.syncSubscription, {
        rebillSubscriptionId,
        rebillPaymentLinkId,
        eventId: pending ? eventId : undefined,
      });
    }
  },
});

// Each transaction paginates a single index and schedules at most two
// jobs per row plus its continuation. The next page starts after this one's
// last slot, even at the boundary between queues.
const DAILY_PAGE_SIZE = 50;
const PROVIDER_INTERVAL_MS = 1000;

export const syncAll = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    phase: v.optional(v.union(v.literal("closed"), v.literal("pending"), v.literal("businesses"))),
    oldestCheckout: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<void> => {
    const page = { numItems: DAILY_PAGE_SIZE, cursor: args.cursor ?? null };
    let delay = 0;
    // Search independently of the business's current checkout. A grant can
    // be revoked and another link opened before the old payment surfaces.
    if (!args.phase || args.phase === "closed") {
      const links = await ctx.db
        .query("rebillUsedLinks")
        .withIndex("by_recover_from", (q) => q.gt("recoverFrom", undefined))
        .paginate(page);
      for (const link of links.page) {
        await ctx.scheduler.runAfter(delay, internal.billing.discoverPayments, {
          startDate: new Date(link.recoverFrom! - 60_000).toISOString(),
          endDate: new Date().toISOString(),
          offset: 0,
          closed: { linkId: link.linkId, canFinish: Date.now() >= (link.recoverUntil ?? Infinity) },
        });
        delay += PROVIDER_INTERVAL_MS;
      }
      await ctx.scheduler.runAfter(
        delay,
        internal.billing.syncAll,
        links.isDone ? { phase: "pending" } : { phase: "closed", cursor: links.continueCursor },
      );
      return;
    }
    if (args.phase !== "businesses") {
      const events = await ctx.db
        .query("rebillWebhookEvents")
        .withIndex("by_pending", (q) => q.gt("pending", undefined))
        .paginate(page);
      for (const event of events.page) {
        await ctx.scheduler.runAfter(delay, internal.billing.syncSubscription, {
          ...event.pending!,
          eventId: event._id,
        });
        delay += PROVIDER_INTERVAL_MS;
      }
      await ctx.scheduler.runAfter(
        delay,
        internal.billing.syncAll,
        events.isDone
          ? { phase: "businesses" }
          : { phase: "pending", cursor: events.continueCursor },
      );
      return;
    }

    const rows = await ctx.db.query("subscriptions").paginate(page);
    let oldestCheckout = args.oldestCheckout;
    for (const row of rows.page) {
      if (row.rebillPaymentLinkId) {
        // Older checkouts predate link timestamps. Include a margin for clock skew.
        const opened = row.rebillCheckoutStartedAt ?? row._creationTime;
        oldestCheckout = Math.min(oldestCheckout ?? Infinity, opened - 60_000);
      }
      if (row.rebillCancelIds?.length || row.rebillDeleteLinkIds?.length) {
        await ctx.scheduler.runAfter(delay, internal.billing.runCleanup, { orgId: row.orgId });
        delay += PROVIDER_INTERVAL_MS;
      }
      if (row.rebillSubscriptionId && row.status !== "cancelled") {
        await ctx.scheduler.runAfter(delay, internal.billing.syncSubscription, {
          rebillSubscriptionId: row.rebillSubscriptionId,
        });
        delay += PROVIDER_INTERVAL_MS;
      }
    }
    if (!rows.isDone) {
      await ctx.scheduler.runAfter(delay, internal.billing.syncAll, {
        phase: "businesses",
        cursor: rows.continueCursor,
        oldestCheckout,
      });
    } else if (oldestCheckout !== undefined) {
      await ctx.scheduler.runAfter(delay, internal.billing.discoverPayments, {
        startDate: new Date(oldestCheckout).toISOString(),
        endDate: new Date().toISOString(),
        offset: 0,
      });
    }
  },
});

// Rebill can redirect before it indexes the charge. Coalesce reloads and
// retry once if the webhook or the first pass hasn't closed the link yet.
const RETURN_RECHECK_MS = 10_000;

export const syncAfterCheckout = internalMutation({
  args: { token: v.string(), retryOf: v.optional(v.number()) },
  handler: async (ctx, { token, retryOf }): Promise<void> => {
    const row = await ctx.db
      .query("subscriptions")
      .withIndex("by_rebill_return_token", (q) => q.eq("rebillReturnToken", token))
      .unique();
    if (!row?.rebillCheckoutReference || !row.rebillPaymentLinkId) return;
    const now = Date.now();
    if (retryOf === undefined) {
      if (now - (row.rebillReturnCheckedAt ?? 0) < RETURN_RECHECK_MS) return;
      await ctx.db.patch(row._id, { rebillReturnCheckedAt: now });
      await ctx.scheduler.runAfter(RETURN_RECHECK_MS, internal.billing.syncAfterCheckout, {
        token,
        retryOf: now,
      });
    } else if (row.rebillReturnCheckedAt !== retryOf) {
      return;
    }
    // Payment search has no link filter. Bound each public return to the
    // newest three pages. The daily job still covers the whole checkout.
    const opened = row.rebillCheckoutStartedAt ?? row._creationTime;
    await ctx.scheduler.runAfter(0, internal.billing.discoverPayments, {
      startDate: new Date(opened - 60_000).toISOString(),
      endDate: new Date(now).toISOString(),
      offset: 0,
      target: { reference: row.rebillCheckoutReference, pagesLeft: 3, finalPass: retryOf !== undefined },
    });
  },
});

const paymentPage = {
  startDate: v.string(),
  endDate: v.string(),
  offset: v.number(),
  closed: v.optional(v.object({ linkId: v.string(), canFinish: v.boolean() })),
  target: v.optional(v.object({
    reference: v.string(),
    pagesLeft: v.number(),
    finalPass: v.optional(v.boolean()), // Older scheduled pages omit this.
  })),
};

/** One fixed date range per pass so new payments cannot shift every offset. */
export const discoverPayments = reportedInternalAction("billing.discoverPayments", {
  args: { ...paymentPage, attempt: v.optional(v.number()) },
  handler: async (ctx, { attempt = 0, ...page }): Promise<void> => {
    try {
      const { checkouts, nextOffset } = await checkoutPayments(
        page.startDate,
        page.endDate,
        page.offset,
        page.closed?.linkId,
      );
      await ctx.runMutation(internal.billing.queueCheckouts, {
        ...page,
        checkouts,
        nextOffset,
      });
    } catch (error) {
      console.error("Rebill: no se pudo consultar la página de pagos.", error);
      // Browser returns have their own bounded retry in syncAfterCheckout.
      if (page.target && !page.target.finalPass) return;
      const wait = page.target ? undefined : SYNC_RETRY_MS[attempt];
      if (wait !== undefined) {
        await ctx.scheduler.runAfter(wait, internal.billing.discoverPayments, {
          ...page,
          attempt: attempt + 1,
        });
      } else {
        await reportFailure("pos", "billing.discoverPayments.retries");
      }
    }
  },
});

/** The daily job already schedules known subscriptions. A return may need
 * to refresh the known first attempt, or clean up a late duplicate. */
export const queueCheckouts = internalMutation({
  args: {
    ...paymentPage,
    checkouts: v.array(checkoutValidator),
    nextOffset: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args): Promise<void> => {
    const { checkouts, startDate, endDate, nextOffset, target, closed } = args;
    let delay = PROVIDER_INTERVAL_MS;
    let canFinish = closed?.canFinish ?? false;
    for (const recovered of checkouts) {
      if (target && recovered.reference !== target.reference) continue;
      const row = await checkoutOwner(ctx, recovered.linkId, recovered);
      const current = row?.rebillSubscriptionId === recovered.subscriptionId;
      if (
        !row ||
        (current && (!target || row.rebillCheckoutReference !== target.reference)) ||
        (await retiredSubscription(ctx, recovered.subscriptionId))
      ) {
        continue;
      }
      // A scheduled sync may exhaust its retries. Require another complete
      // pass after all matches have reached the durable cancellation queue.
      canFinish = false;
      await ctx.scheduler.runAfter(delay, internal.billing.syncSubscription, {
        rebillSubscriptionId: recovered.subscriptionId,
        recovered,
      });
      delay += PROVIDER_INTERVAL_MS;
    }
    if (nextOffset !== null && (!target || target.pagesLeft > 1)) {
      await ctx.scheduler.runAfter(delay, internal.billing.discoverPayments, {
        startDate,
        endDate,
        offset: nextOffset,
        closed: closed && { ...closed, canFinish },
        target: target && { ...target, pagesLeft: target.pagesLeft - 1 },
      });
    } else if (closed && canFinish) {
      const link = await usedLink(ctx, closed.linkId);
      // Cancellation claims precede the actual request to Rebill. Wait for
      // cleanupDone to acknowledge the cancellation before retiring the search.
      if (link && !(await ctx.db.get(link.subscriptionId))?.rebillCancelIds?.length) {
        await ctx.db.patch(link._id, { recoverFrom: undefined, recoverUntil: undefined });
      }
    }
  },
});
