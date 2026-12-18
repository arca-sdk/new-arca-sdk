/**
 * Whether a business may keep using the POS, decided from what Rebill last
 * told us about its subscription. Pure, so the Convex functions that enforce
 * it and the pages that explain it to the owner agree, and so the dates can
 * be tested without a clock.
 */

/** What the subscription costs, for the pages that say so. */
export const SUBSCRIPTION_PRICE_ARS = 50_000;

/** How long a new business uses the POS before it has to subscribe. */
export const TRIAL_DAYS = 30;

/**
 * How long a business keeps selling after a charge fails. Rebill retries the
 * card for about ten days before it gives up; a shop must not lose its
 * register over an expired card in the meantime.
 */
export const GRACE_DAYS = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Rebill's subscription statuses, reduced to what changes the access:
 * - `trialing`: never subscribed; `trialEndsAt` rules.
 * - `active`: the last charge went through.
 * - `past_due`: a charge failed and Rebill is retrying, or gave up and
 *   paused the subscription. Both wait for the owner to fix the card.
 * - `cancelled`: ended for good (cancelled, or a fixed term that finished).
 */
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "cancelled";

/** The fields of a `subscriptions` row the decision depends on. */
export interface SubscriptionState {
  status: SubscriptionStatus;
  /** End of the free trial (ms since epoch). */
  trialEndsAt: number;
  /** End of the last period that was paid for (ms since epoch), if any. */
  paidThrough?: number;
}

export type SubscriptionAccess =
  /** Using the free trial, which ends at `until`. */
  | { allowed: true; reason: "trial"; until: number }
  /** Paid up; the next charge is at `until` when Rebill said when. */
  | { allowed: true; reason: "active"; until?: number }
  /** A charge failed; the register closes at `until` unless it is paid. */
  | { allowed: true; reason: "grace"; until: number }
  /** Cancelled, with paid days left until `until`. */
  | { allowed: true; reason: "cancelled_paid"; until: number }
  | { allowed: false; reason: "trial_ended" | "unpaid" | "cancelled" };

export function trialEndsAt(startedAt: number): number {
  return startedAt + TRIAL_DAYS * DAY_MS;
}

/**
 * The access of a business at `now`. A trial that is still running outlives
 * anything that happened to a subscription meanwhile: a first payment that
 * was rejected, or a subscription cancelled on day two, does not take away
 * days that were free anyway.
 */
export function subscriptionAccess(
  state: SubscriptionState,
  now: number,
): SubscriptionAccess {
  if (state.status === "active") {
    return { allowed: true, reason: "active", until: state.paidThrough };
  }
  if (now < state.trialEndsAt) {
    return { allowed: true, reason: "trial", until: state.trialEndsAt };
  }
  if (state.status === "trialing") {
    return { allowed: false, reason: "trial_ended" };
  }
  if (state.status === "past_due") {
    const graceEndsAt = (state.paidThrough ?? state.trialEndsAt) + GRACE_DAYS * DAY_MS;
    return now < graceEndsAt
      ? { allowed: true, reason: "grace", until: graceEndsAt }
      : { allowed: false, reason: "unpaid" };
  }
  return state.paidThrough !== undefined && now < state.paidThrough
    ? { allowed: true, reason: "cancelled_paid", until: state.paidThrough }
    : { allowed: false, reason: "cancelled" };
}

/** The statuses Rebill's API documents today. */
const REBILL_STATUSES = [
  "active",
  "processing",
  "retrying",
  "paused",
  "defaulted",
  "cancelled",
  "finished",
];

/** Whether `status` is one Rebill documents, for whoever wants to log the rest. */
export function isKnownRebillStatus(status: string): boolean {
  return REBILL_STATUSES.includes(status);
}

/** What Rebill calls the state of a subscription, as its API returns it. */
export function statusFromRebill(status: string): SubscriptionStatus {
  switch (status) {
    case "active":
    // A charge in flight; the outcome arrives as its own notification.
    case "processing":
      return "active";
    case "cancelled":
    case "finished":
      return "cancelled";
    // retrying, paused, defaulted, and anything Rebill adds later. An
    // unknown status starts the grace period on purpose: closing the register
    // of a shop that may well be paid up, because Rebill named something new,
    // costs it sales, while the grace period costs at most GRACE_DAYS and
    // billing.applySubscription logs the status so it gets mapped.
    default:
      return "past_due";
  }
}
