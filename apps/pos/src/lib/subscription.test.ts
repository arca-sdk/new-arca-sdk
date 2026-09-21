import { describe, expect, it } from "vitest";
import {
  GRACE_DAYS,
  TRIAL_DAYS,
  isKnownRebillStatus,
  statusFromRebill,
  subscriptionAccess,
  trialEndsAt,
} from "./subscription.ts";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 0, 1);
const TRIAL_END = trialEndsAt(START);

describe("subscriptionAccess", () => {
  it("lets a new business in until its trial ends", () => {
    const state = { status: "trialing" as const, trialEndsAt: TRIAL_END };
    expect(TRIAL_END).toBe(START + TRIAL_DAYS * DAY);
    expect(subscriptionAccess(state, TRIAL_END - 1)).toEqual({
      allowed: true,
      reason: "trial",
      until: TRIAL_END,
    });
    expect(subscriptionAccess(state, TRIAL_END)).toEqual({
      allowed: false,
      reason: "trial_ended",
    });
  });

  it("lets a paid-up business in, whatever happened to its trial", () => {
    const paidThrough = TRIAL_END + 30 * DAY;
    expect(
      subscriptionAccess(
        { status: "active", trialEndsAt: TRIAL_END, paidThrough },
        TRIAL_END + 5 * DAY,
      ),
    ).toEqual({ allowed: true, reason: "active", until: paidThrough });
  });

  it("stays active when Rebill is late to charge", () => {
    // The renewal notification has not arrived yet; closing the register on
    // our own clock would punish the shop for Rebill's delay.
    const paidThrough = TRIAL_END + 30 * DAY;
    expect(
      subscriptionAccess(
        { status: "active", trialEndsAt: TRIAL_END, paidThrough },
        paidThrough + DAY,
      ).allowed,
    ).toBe(true);
  });

  it("gives a failed charge a grace period counted from the last paid day", () => {
    const paidThrough = TRIAL_END + 30 * DAY;
    const state = { status: "past_due" as const, trialEndsAt: TRIAL_END, paidThrough };
    const graceEnd = paidThrough + GRACE_DAYS * DAY;
    expect(subscriptionAccess(state, graceEnd - 1)).toEqual({
      allowed: true,
      reason: "grace",
      until: graceEnd,
    });
    expect(subscriptionAccess(state, graceEnd)).toEqual({
      allowed: false,
      reason: "unpaid",
    });
  });

  it("does not take trial days away when the first payment is rejected", () => {
    const state = { status: "past_due" as const, trialEndsAt: TRIAL_END };
    expect(subscriptionAccess(state, START + DAY)).toEqual({
      allowed: true,
      reason: "trial",
      until: TRIAL_END,
    });
    // Never paid: the grace period hangs from the end of the trial.
    expect(subscriptionAccess(state, TRIAL_END + GRACE_DAYS * DAY).allowed).toBe(false);
  });

  it("honors the days a cancelled subscription had already paid for", () => {
    const paidThrough = TRIAL_END + 30 * DAY;
    const state = { status: "cancelled" as const, trialEndsAt: TRIAL_END, paidThrough };
    expect(subscriptionAccess(state, paidThrough - 1)).toEqual({
      allowed: true,
      reason: "cancelled_paid",
      until: paidThrough,
    });
    expect(subscriptionAccess(state, paidThrough)).toEqual({
      allowed: false,
      reason: "cancelled",
    });
  });
});

describe("statusFromRebill", () => {
  it("reads Rebill's statuses", () => {
    expect(statusFromRebill("active")).toBe("active");
    expect(statusFromRebill("processing")).toBe("active");
    expect(statusFromRebill("retrying")).toBe("past_due");
    expect(statusFromRebill("paused")).toBe("past_due");
    expect(statusFromRebill("defaulted")).toBe("past_due");
    expect(statusFromRebill("cancelled")).toBe("cancelled");
    expect(statusFromRebill("finished")).toBe("cancelled");
  });

  it("starts the grace period on a status it does not know, and can tell it is unknown", () => {
    expect(statusFromRebill("something_new")).toBe("past_due");
    expect(isKnownRebillStatus("something_new")).toBe(false);
    expect(isKnownRebillStatus("retrying")).toBe(true);
  });
});
