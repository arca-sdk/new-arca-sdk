import { describe, expect, it } from "vitest";
import {
  GRACE_DAYS,
  isKnownRebillStatus,
  paidMonthEndsAt,
  statusFromRebill,
  subscriptionAccess,
  trialEndsAt,
} from "./subscription.ts";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 0, 1);
const TRIAL_END = trialEndsAt(START);

it.each([
  ["2026-05-01T15:00:00Z", "2026-06-01T15:00:00Z"],
  ["2026-01-31T15:00:00Z", "2026-02-28T15:00:00Z"],
  // Still January 31 in Argentina, even though the UTC date is February 1.
  ["2028-02-01T02:30:00Z", "2028-03-01T02:30:00Z"],
])("credits one monthly payment on %s through %s", (paid, end) => {
  expect(paidMonthEndsAt(Date.parse(paid))).toBe(Date.parse(end));
});

describe("subscriptionAccess", () => {
  it("gives a new business exactly 30 days from its first visit", () => {
    const state = { status: "trialing" as const, trialEndsAt: TRIAL_END };
    expect(TRIAL_END).toBe(START + 30 * DAY);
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

  it("allows a delayed renewal only for the usual grace period", () => {
    const paidThrough = TRIAL_END + 30 * DAY;
    const state = { status: "active" as const, trialEndsAt: TRIAL_END, paidThrough };
    expect(subscriptionAccess(state, paidThrough + DAY).reason).toBe("grace");
    expect(subscriptionAccess(state, paidThrough + GRACE_DAYS * DAY).allowed).toBe(false);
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

  it("keeps exactly the trial when the first payment is rejected", () => {
    const state = { status: "past_due" as const, trialEndsAt: TRIAL_END };
    expect(subscriptionAccess(state, START + DAY)).toEqual({
      allowed: true,
      reason: "trial",
      until: TRIAL_END,
    });
    expect(subscriptionAccess(state, TRIAL_END - 1).allowed).toBe(true);
    expect(subscriptionAccess(state, TRIAL_END)).toEqual({ allowed: false, reason: "unpaid" });
    expect(subscriptionAccess({ ...state, status: "active" }, TRIAL_END).allowed).toBe(false);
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
    expect(statusFromRebill("processing")).toBeNull();
    expect(statusFromRebill("retrying")).toBe("past_due");
    expect(statusFromRebill("paused")).toBe("past_due");
    expect(statusFromRebill("defaulted")).toBe("past_due");
    expect(statusFromRebill("cancelled")).toBe("cancelled");
    expect(statusFromRebill("finished")).toBe("cancelled");
  });

  it("treats an unknown status as past due", () => {
    expect(statusFromRebill("something_new")).toBe("past_due");
    expect(isKnownRebillStatus("something_new")).toBe(false);
    expect(isKnownRebillStatus("retrying")).toBe(true);
  });
});
