import { v } from "convex/values";
import {
  isKnownRebillStatus,
  statusFromRebill,
  trialEndsAt,
} from "../src/lib/subscription";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireAdminOrgId, requireOrg, requireOrgId } from "./auth";
import {
  cancelSubscription,
  createCardUpdateLink,
  createPaymentLink,
  deletePaymentLink,
  endSubscription,
  getSubscription,
  requireEnv,
} from "./rebill";

/** Convex exposes deployment env vars on `process.env`, without Node's types. */
declare const process: { env: Record<string, string | undefined> };

/**
 * The subscription of each business to the POS, billed by Rebill.
 *
 * Rebill is the source of truth and this table its copy: a notification only
 * says which subscription changed, and syncSubscription then asks Rebill's
 * API for its state. That way a replayed or out-of-order delivery cannot
 * write anything stale, and the daily cron repairs a delivery that never
 * came.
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
        ? { status: row.status, trialEndsAt: row.trialEndsAt, paidThrough: row.paidThrough }
        : null,
      /** Whether Rebill still has a subscription that can take another card. */
      canChangeCard:
        row?.rebillSubscriptionId !== undefined &&
        (row.rebillStatus === "active" || row.rebillStatus === "retrying"),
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

/**
 * Keeps the first payment link a business was given and says which one that
 * is. Two checkouts started at once (a double click, two admins) each create
 * a link at Rebill; if the second replaced the first, a payment through the
 * first would find no business. The loser's link comes back in `discarded`
 * for the caller to delete.
 */
export const setPaymentLink = internalMutation({
  args: { orgId: v.string(), id: v.string(), url: v.string() },
  handler: async (ctx, args): Promise<{ url: string; discarded?: string }> => {
    const row = await ensureSubscription(ctx, args.orgId);
    if (row.rebillPaymentLinkUrl) {
      return { url: row.rebillPaymentLinkUrl, discarded: args.id };
    }
    await ctx.db.patch(row._id, {
      rebillPaymentLinkId: args.id,
      rebillPaymentLinkUrl: args.url,
    });
    return { url: args.url };
  },
});

/**
 * The Rebill checkout where the owner subscribes the business. The link is
 * the business's own and is kept until it is paid, because the first payment
 * only says which link it came through: that is how it finds this business.
 */
export const createCheckout = action({
  args: {},
  handler: async (ctx): Promise<string> => {
    const orgId = await requireAdminOrgId(ctx);
    const row: Doc<"subscriptions"> = await ctx.runMutation(internal.billing.ensureRow, {
      orgId,
    });
    if (row.status === "active") {
      throw new Error("El negocio ya tiene una suscripción activa.");
    }
    if (row.rebillPaymentLinkUrl) return row.rebillPaymentLinkUrl;

    const appUrl = process.env.APP_URL;
    const link = await createPaymentLink({
      planId: requireEnv("REBILL_PLAN_ID"),
      returnUrl: appUrl ? `${appUrl.replace(/\/$/, "")}/billing/return` : undefined,
    });
    const kept: { url: string; discarded?: string } = await ctx.runMutation(
      internal.billing.setPaymentLink,
      { orgId, ...link },
    );
    if (kept.discarded) await deletePaymentLink(kept.discarded);
    return kept.url;
  },
});

/** A Rebill page where the owner replaces the card the subscription charges. */
export const createCardChange = action({
  args: {},
  handler: async (ctx): Promise<string> => {
    const orgId = await requireAdminOrgId(ctx);
    const row: Doc<"subscriptions"> | null = await ctx.runQuery(internal.billing.rowOf, {
      orgId,
    });
    if (!row?.rebillSubscriptionId) {
      throw new Error("El negocio todavía no tiene una suscripción.");
    }
    return await createCardUpdateLink(row.rebillSubscriptionId);
  },
});

/**
 * Cancels the subscription. Rebill ends it on the spot, so the state is read
 * first: `paidThrough` has to be current for the business to keep the days
 * it already paid for.
 */
export const cancel = action({
  args: {},
  handler: async (ctx): Promise<null> => {
    const orgId = await requireAdminOrgId(ctx);
    const row: Doc<"subscriptions"> | null = await ctx.runQuery(internal.billing.rowOf, {
      orgId,
    });
    if (!row?.rebillSubscriptionId || row.status === "cancelled") {
      throw new Error("El negocio no tiene una suscripción para cancelar.");
    }
    const before = await getSubscription(row.rebillSubscriptionId);
    await ctx.runMutation(internal.billing.applySubscription, { subscription: before });
    const after = await cancelSubscription(row.rebillSubscriptionId);
    await ctx.runMutation(internal.billing.applySubscription, { subscription: after });
    return null;
  },
});

const rebillSubscriptionValidator = v.object({
  id: v.string(),
  status: v.string(),
  statusDetail: v.optional(v.string()),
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
  args: { orgId: v.string(), cancelId: v.string() },
  handler: async (ctx, { orgId, cancelId }) => {
    const row = await subscriptionOf(ctx, orgId);
    if (row?.rebillSubscriptionId === cancelId || !row?.rebillCancelIds?.includes(cancelId)) {
      return false;
    }
    if (!(await retiredSubscription(ctx, cancelId))) {
      await ctx.db.insert("rebillRetiredSubscriptions", { rebillId: cancelId });
    }
    return true;
  },
});

/**
 * Writes what Rebill says about a subscription onto the business it belongs
 * to: the one that already has it, or the one whose payment link it came
 * through. What is left to tidy up at Rebill is stored on the row in this
 * same transaction (the ids are only known here, so a cleanup that was not
 * written down could never be retried) and returned so the caller knows to
 * start runCleanup.
 *
 * A business can end up with two subscriptions at Rebill: a rejected first
 * payment leaves a paused one behind, and the owner pays again through the
 * same link. The one that charges wins and the other is cancelled, so it can
 * never retry its way into a second charge.
 */
export const applySubscription = internalMutation({
  args: {
    subscription: rebillSubscriptionValidator,
    rebillPaymentLinkId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { subscription, rebillPaymentLinkId },
  ): Promise<RebillCleanup | null> => {
    let row = await ctx.db
      .query("subscriptions")
      .withIndex("by_rebill_subscription", (q) =>
        q.eq("rebillSubscriptionId", subscription.id),
      )
      .unique();
    if (!row && rebillPaymentLinkId) {
      row = await ctx.db
        .query("subscriptions")
        .withIndex("by_rebill_payment_link", (q) =>
          q.eq("rebillPaymentLinkId", rebillPaymentLinkId),
        )
        .unique();
      if (!row) {
        const used = await ctx.db
          .query("rebillUsedLinks")
          .withIndex("by_link", (q) => q.eq("linkId", rebillPaymentLinkId))
          .unique();
        if (used) row = await ctx.db.get(used.subscriptionId);
      }
    }
    if (!row) return null;

    if (!isKnownRebillStatus(subscription.status)) {
      console.warn(
        `Rebill: estado desconocido "${subscription.status}" en ${subscription.id}; se trata como un cobro fallido.`,
      );
    }
    const status = statusFromRebill(subscription.status);
    const previous = row.rebillSubscriptionId;
    const cancelIds = new Set(row.rebillCancelIds ?? []);
    const deleteLinkIds = new Set(row.rebillDeleteLinkIds ?? []);

    // A read that started before cancellation may arrive after it, or
    // while cleanup is still waiting for Rebill to confirm the cancellation.
    const isSecond = previous !== undefined && previous !== subscription.id;
    if (
      (previous === subscription.id && row.status === "cancelled") ||
      (isSecond && (await retiredSubscription(ctx, subscription.id)))
    ) {
      return { orgId: row.orgId, cancelIds: [...cancelIds], deleteLinkIds: [...deleteLinkIds] };
    }

    // Only the current checkout can replace an unpaid subscription. A late
    // payment through an already spent link must never displace its winner.
    if (
      isSecond &&
      (row.status === "active" || rebillPaymentLinkId !== row.rebillPaymentLinkId)
    ) {
      cancelIds.add(subscription.id);
      await ctx.db.patch(row._id, { rebillCancelIds: [...cancelIds] });
      return { orgId: row.orgId, cancelIds: [...cancelIds], deleteLinkIds: [...deleteLinkIds] };
    }
    if (isSecond) cancelIds.add(previous);
    cancelIds.delete(subscription.id);
    if (status === "active" && row.rebillPaymentLinkId) {
      await ctx.db.insert("rebillUsedLinks", {
        linkId: row.rebillPaymentLinkId,
        subscriptionId: row._id,
      });
      deleteLinkIds.add(row.rebillPaymentLinkId);
    }

    await ctx.db.patch(row._id, {
      status,
      rebillSubscriptionId: subscription.id,
      rebillStatus: subscription.status,
      rebillStatusDetail: subscription.statusDetail,
      cardLast4: subscription.cardLast4 ?? row.cardLast4,
      // Only a subscription in good standing has paid up to its next charge;
      // while a charge is failing, that date is just the next retry.
      ...(status === "active" && subscription.nextChargeDate !== undefined
        ? { paidThrough: subscription.nextChargeDate }
        : {}),
      ...(status === "active"
        ? { rebillPaymentLinkId: undefined, rebillPaymentLinkUrl: undefined }
        : {}),
      rebillCancelIds: [...cancelIds],
      rebillDeleteLinkIds: [...deleteLinkIds],
      syncedAt: Date.now(),
    });
    return { orgId: row.orgId, cancelIds: [...cancelIds], deleteLinkIds: [...deleteLinkIds] };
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
    await ctx.db.patch(row._id, {
      rebillCancelIds: (row.rebillCancelIds ?? []).filter((id) => id !== args.cancelId),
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
export const syncSubscription = internalAction({
  args: {
    rebillSubscriptionId: v.string(),
    rebillPaymentLinkId: v.optional(v.string()),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 0;
    try {
      const subscription = await getSubscription(args.rebillSubscriptionId);
      const cleanup = await ctx.runMutation(internal.billing.applySubscription, {
        subscription,
        rebillPaymentLinkId: args.rebillPaymentLinkId,
      });
      if (!cleanup) {
        console.warn(`Rebill: la suscripción ${subscription.id} no es de ningún negocio.`);
        return;
      }
      if (cleanup.cancelIds.length > 0 || cleanup.deleteLinkIds.length > 0) {
        await ctx.scheduler.runAfter(0, internal.billing.runCleanup, { orgId: cleanup.orgId });
      }
    } catch (error) {
      const wait = SYNC_RETRY_MS[attempt];
      console.error(
        `Rebill: no se pudo sincronizar ${args.rebillSubscriptionId} (intento ${attempt + 1}).`,
        error,
      );
      if (wait === undefined) return;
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
export const runCleanup = internalAction({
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
        const claimed = await endSubscription(cancelId, () =>
          ctx.runMutation(internal.billing.claimCancellation, target),
        );
        if (claimed) await ctx.runMutation(internal.billing.cleanupDone, target);
      });
    }
    for (const deleteLinkId of row.rebillDeleteLinkIds ?? []) {
      await attemptOne(`borrar el link ${deleteLinkId}`, async () => {
        await deletePaymentLink(deleteLinkId);
        await ctx.runMutation(internal.billing.cleanupDone, { orgId: args.orgId, deleteLinkId });
      });
    }
    if (pending.length === 0) return;
    const wait = SYNC_RETRY_MS[attempt];
    if (wait === undefined) {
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
    await ctx.db.insert("rebillWebhookEvents", { logId: args.logId, event: args.event });
    if (!args.subscriptionId) return;
    await ctx.scheduler.runAfter(0, internal.billing.syncSubscription, {
      rebillSubscriptionId: args.subscriptionId,
      rebillPaymentLinkId: args.paymentLinkId,
    });
  },
});

export const dailyWork = internalQuery({
  args: {},
  handler: async (ctx) => {
    // One row per business: small enough to read whole for a long time.
    const rows = await ctx.db.query("subscriptions").collect();
    return {
      subscriptionIds: rows
        .filter((row) => row.rebillSubscriptionId !== undefined && row.status !== "cancelled")
        .map((row) => row.rebillSubscriptionId!),
      cleanupOrgIds: rows
        .filter(
          (row) =>
            (row.rebillCancelIds ?? []).length > 0 ||
            (row.rebillDeleteLinkIds ?? []).length > 0,
        )
        .map((row) => row.orgId),
    };
  },
});

/**
 * The daily pass: every live subscription is read again, for the deliveries
 * that never came, and every cleanup that ran out of retries gets another go.
 */
export const syncAll = internalAction({
  args: {},
  handler: async (ctx) => {
    const work: { subscriptionIds: string[]; cleanupOrgIds: string[] } = await ctx.runQuery(
      internal.billing.dailyWork,
      {},
    );
    // Spread out so a long list stays under Rebill's rate limit.
    let delay = 0;
    for (const orgId of work.cleanupOrgIds) {
      await ctx.scheduler.runAfter(delay, internal.billing.runCleanup, { orgId });
      delay += 1000;
    }
    for (const rebillSubscriptionId of work.subscriptionIds) {
      await ctx.scheduler.runAfter(delay, internal.billing.syncSubscription, {
        rebillSubscriptionId,
      });
      delay += 1000;
    }
  },
});
