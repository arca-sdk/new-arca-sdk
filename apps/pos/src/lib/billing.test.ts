import { defineTestApp } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as billing from "../../convex/billing";
import schema from "../../convex/schema";
import { paidMonthEndsAt } from "./subscription";

const { createTest, internal, api } = defineTestApp({ schema }).defineModules({ billing });
const jobs = internal.billing;
const orgId = "shop";
const now = Date.parse("2026-06-15T15:00:00Z");
const day = 86_400_000;
const monthEnd = paidMonthEndsAt(now);
const iso = (time: number) => new Date(time).toISOString();
const remote = (id: string, status: string, time = now) => ({
  id,
  status,
  updatedAt: iso(time),
  plan: { id: "pos" },
});
const payment = (subscriptionId: string, linkId = "link") => ({
  subscriptionId,
  createdAt: iso(now),
  status: "approved",
  amount: 50_000,
  currency: "ARS",
  type: "first_subscription_payment",
  origin: "checkout_landing",
  metadata: { paymentLinkId: linkId },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("REBILL_SECRET_KEY", "mock");
  vi.stubEnv("REBILL_PLAN_ID", "pos");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected Rebill request")));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function rebill(answer: (path: string, method: string, body: string) => unknown) {
  const requests = vi.fn(async (url: string, init: RequestInit) =>
    Response.json(
      await answer(new URL(url).pathname.slice(3), init.method!, String(init.body)),
    ),
  );
  vi.stubGlobal("fetch", requests);
  return requests;
}

async function setup() {
  const t = createTest();
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId,
      trialEndsAt: now - 60 * day,
      status: "trialing",
      rebillPaymentLinkId: "link",
      rebillPaymentLinkUrl: "https://pay.rebill.com/shop/link",
    }),
  );
  const apply = (id: string, status: string, updatedAt = now, paidThrough?: number) =>
    t.mutation(jobs.applySubscription, {
      subscription: { id, status, updatedAt, paidThrough },
      rebillPaymentLinkId: "link",
    });
  const row = () => t.query(jobs.rowOf, { orgId });
  const sell = () => t.run((ctx) => billing.requireSubscription(ctx, orgId));
  const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { t, apply, row, sell, drain };
}

it("recovers the only paid duplicate before cleanup can cancel it, then retires the loser", async () => {
  const { t, row, apply, sell, drain } = await setup();
  await apply("A", "retrying");
  await apply("B", "retrying");
  await expect(sell()).rejects.toThrow("vencida");
  const cancelled: string[] = [];
  rebill((path, method) => {
    if (method === "DELETE") return {};
    if (path === "/payments/search") return { records: [payment("B")] };
    const id = path.split("/").at(-1)!;
    if (method === "PATCH") {
      cancelled.push(id);
      return remote(id, "cancelled");
    }
    return remote(id, id === "B" ? "active" : "retrying");
  });
  await t.action(jobs.runCleanup, { orgId });
  await drain();
  expect(cancelled).toEqual(["A"]);
  expect(await row()).toMatchObject({
    rebillSubscriptionId: "B",
    paidThrough: monthEnd,
    status: "active",
    rebillCancelIds: [],
  });
  await apply("B", "active", now, monthEnd);
  await sell();
});

it.each(["processing", "retrying", "active"])(
  "keeps an unsettled %s candidate recoverable",
  async (status) => {
    const { t, apply, row } = await setup();
    await apply("A", "retrying");
    await apply("B", "retrying");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const requests = rebill((path) =>
      path === "/payments/search" ? { records: [] } : remote("B", status),
    );
    await t.action(jobs.runCleanup, { orgId });
    expect(requests.mock.calls.some(([, init]) => init.method === "PATCH")).toBe(false);
    expect((await row())?.rebillCancelIds).toEqual(["B"]);
    await apply("B", "active", now + 1, monthEnd);
    expect(await row()).toMatchObject({ rebillSubscriptionId: "B", rebillCancelIds: ["A"] });
  },
);

it("keeps a cancellation claim through a lost response and a late approval", async () => {
  const { t, row, apply } = await setup();
  await apply("A", "paused");
  await apply("B", "paused");
  vi.spyOn(console, "error").mockImplementation(() => {});
  rebill(async (_, method) => {
    if (method === "GET") return remote("B", "paused");
    await apply("B", "active", now + 1, monthEnd);
    throw new Error("timeout");
  });
  await t.action(jobs.runCleanup, { orgId });
  expect(await row()).toMatchObject({ rebillSubscriptionId: "A", rebillCancelIds: ["B"] });
  const retry = rebill((_, method) => {
    if (method === "POST") throw new Error("payment search unavailable");
    return remote("B", method === "PATCH" ? "cancelled" : "active");
  });
  await t.action(jobs.runCleanup, { orgId });
  expect(retry.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "PATCH"]);
  await apply("B", "active", now + 2, monthEnd);
  expect(await row()).toMatchObject({ rebillSubscriptionId: "A", rebillCancelIds: [] });
});

it("links an approved first charge on a subscription-only delivery", async () => {
  const { t, row, drain } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  let searches = 0;
  rebill((_, method) => {
    if (method === "GET") return remote("A", "active");
    if (method === "DELETE") return {};
    return { records: ++searches === 1 ? [] : [payment("A")] };
  });
  await t.mutation(jobs.receiveNotification, {
    event: "subscription.created",
    subscriptionId: "A",
    logId: "delivery",
  });
  await drain();
  expect(await row()).toMatchObject({ rebillSubscriptionId: "A", paidThrough: monthEnd });
});

it("discovers a link-only checkout on a later payment page, including a retry without link metadata", async () => {
  const { t, row, drain } = await setup();
  const offsets: number[] = [];
  rebill((path, method, body) => {
    if (method === "DELETE") return {};
    if (path === "/subscriptions/A") return remote("A", "active");
    const { filters, pagination } = JSON.parse(body);
    if (filters.subscriptionId) {
      return {
        records: [{ ...payment("A"), type: "retry_subscription_payment", metadata: null }],
      };
    }
    offsets.push(pagination.offset);
    if (!pagination.offset) {
      return {
        records: [payment("X", "foreign"), payment("Y", "other")],
        pagination: { hasNextPage: true },
      };
    }
    // X was refunded after page one. Filtering by status on the server
    // would shift A before the requested offset and miss it altogether.
    return {
      records: filters.status ? [] : [{ ...payment("A"), status: "rejected" }],
      pagination: { hasNextPage: false },
    };
  });
  await t.mutation(jobs.syncAll, {});
  await drain();
  expect(offsets).toEqual([0, 2]);
  expect(await row()).toMatchObject({ rebillSubscriptionId: "A", paidThrough: monthEnd });
});

it("requires the issued checkout reference on new links and rejects another plan", async () => {
  const t = createTest();
  const admin = t.withIdentity({ org_id: orgId, org_role: "org:admin" });
  rebill(() => ({ id: "link", url: "https://pay.rebill.com/shop/link" }));
  const url = await admin.action(api.billing.createCheckout);
  const posCheckout = new URL(url).searchParams.get("posCheckout");
  expect(posCheckout).toBeTruthy();
  for (const [plan, reference] of [
    ["pos", "link.wrong"],
    ["other", posCheckout],
    ["pos", posCheckout],
  ]) {
    rebill((_, method) =>
      method === "GET"
        ? { ...remote("A", "active"), plan: { id: plan } }
        : { records: [{ ...payment("A"), metadata: { posCheckout: reference } }] },
    );
    await t.action(jobs.syncSubscription, { rebillSubscriptionId: "A" });
    const row = await t.query(jobs.rowOf, { orgId });
    expect(row?.rebillSubscriptionId).toBe(
      plan === "pos" && reference === posCheckout ? "A" : undefined,
    );
  }
});

it.each([now - 1, now])(
  "ignores a slower payment search at revision %i after renewal",
  async (stamp) => {
    const { t, apply, row, sell } = await setup();
    await apply("A", "active", now - 2, now - 15 * day);
    let calls = 0;
    rebill(async (_, method) => {
      if (method === "GET") return remote("A", "active", calls === 0 ? stamp : now);
      if (++calls === 1) {
        // The renewal finishes while the first search is still in flight.
        await sync();
        return { records: [{ ...payment("A"), createdAt: iso(now - 45 * day) }] };
      }
      return { records: [payment("A")] };
    });
    const sync = () => t.action(jobs.syncSubscription, { rebillSubscriptionId: "A" });
    await sync();
    expect(calls).toBe(2);
    expect((await row())?.paidThrough).toBe(monthEnd);
    await sell();
    await apply("A", "cancelled", now, now - 15 * day);
    await apply("A", "active", now + 1, monthEnd);
    expect(await row()).toMatchObject({ status: "cancelled", paidThrough: monthEnd });
  },
);

it("pages both daily queues within transaction limits and spaces every provider job", async () => {
  const t = createTest({ transactionLimits: { functionsScheduled: 101, documentsRead: 102 } });
  const count = 107;
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("subscriptions", {
        orgId: String(i),
        trialEndsAt: 0,
        status: "active",
        rebillSubscriptionId: `s${i}`,
        rebillDeleteLinkIds: [`link${i}`],
      });
      await ctx.db.insert("rebillWebhookEvents", {
        event: "payment.created",
        logId: String(i),
        pending: { rebillSubscriptionId: `s${i}`, rebillPaymentLinkId: `checkout${i}` },
      });
    }
    await ctx.db.insert("subscriptions", {
      orgId: "cancelled",
      status: "cancelled",
      trialEndsAt: 0,
      rebillSubscriptionId: "ended",
    });
  });

  // Walk just the page continuations. Provider actions stay on the fake clock.
  let page = {};
  let since = 0;
  const scheduled: string[] = [];
  do {
    await t.mutation(jobs.syncAll, page);
    const latest = await t.query((ctx) =>
      ctx.db.system.query("_scheduled_functions").order("desc").take(101),
    );
    const batch = latest.filter((job) => job._creationTime > since).reverse();
    since = latest[0]!._creationTime;
    const next = batch.find((job) => job.name === "billing:syncAll");
    for (const job of batch) {
      if (job === next) continue;
      expect(job.scheduledTime).toBe(now + scheduled.length * 1000);
      const args = job.args[0];
      scheduled.push(
        args.orgId ?? (args.eventId ? "event:" : "sync:") + args.rebillSubscriptionId,
      );
    }
    if (!next) break;
    page = next.args[0];
    vi.setSystemTime(next.scheduledTime);
  } while (scheduled.length <= 3 * count);
  expect(scheduled).toHaveLength(count * 3);
  for (let i = 0; i < count; i++) {
    expect(scheduled).toContain(`event:s${i}`);
    expect(scheduled).toContain(`sync:s${i}`);
    expect(scheduled).toContain(String(i));
  }
});

it("does not transfer a subscription or its card details when checkout evidence conflicts", async () => {
  const { t, row } = await setup();
  const other = await t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId: "other",
      status: "active",
      trialEndsAt: 0,
      rebillSubscriptionId: "A",
      cardLast4: "1234",
    }),
  );
  const before = await t.run((ctx) => ctx.db.get(other));
  const recovered = { subscriptionId: "A", linkId: "link" };
  const subscription = {
    id: "A",
    planId: "pos",
    status: "active",
    updatedAt: now,
    paidThrough: monthEnd,
  };
  await t.mutation(jobs.applySubscription, { subscription, recovered });
  await t.mutation(jobs.applySubscription, { subscription, rebillPaymentLinkId: "link" });
  await t.mutation(jobs.applySubscription, {
    subscription: {
      ...subscription,
      id: "B",
      checkout: { subscriptionId: "B", linkId: "other" },
    },
    recovered: { ...recovered, subscriptionId: "B" },
  });
  expect(await t.run((ctx) => ctx.db.get(other))).toEqual(before);
  expect((await row())?.rebillSubscriptionId).toBeUndefined();
  expect((await row())?.cardLast4).toBeUndefined();
});

it("keeps a pending payment across exhausted retries until the daily pass", async () => {
  const { t, row, drain } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const delivery = {
    event: "payment.created",
    subscriptionId: "A",
    paymentLinkId: "link",
    logId: "one",
  };
  await t.mutation(jobs.receiveNotification, delivery);
  await t.mutation(jobs.receiveNotification, delivery);
  await drain();
  expect(fetch).toHaveBeenCalledTimes(5);
  expect((await row())?.rebillSubscriptionId).toBeUndefined();
  rebill((path, method) => {
    if (method === "DELETE") return {};
    if (path === "/payments/search")
      return { records: [payment("A")], pagination: { hasNextPage: false } };
    return remote("A", "active");
  });
  await t.mutation(jobs.syncAll, {});
  await drain();
  expect(await row()).toMatchObject({ rebillSubscriptionId: "A", paidThrough: monthEnd });
  expect(
    (await t.query((ctx) => ctx.db.query("rebillWebhookEvents").unique()))?.pending,
  ).toBeUndefined();
});

it("deduplicates unmatched payments without provider calls or daily retries", async () => {
  const t = createTest();
  const delivery = {
    event: "payment.created",
    subscriptionId: "other",
    paymentLinkId: "unknown",
    logId: "foreign",
  };
  await t.mutation(jobs.receiveNotification, delivery);
  await t.mutation(jobs.receiveNotification, delivery);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  await t.mutation(jobs.syncAll, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(fetch).not.toHaveBeenCalled();
  const event = await t.query((ctx) => ctx.db.query("rebillWebhookEvents").unique());
  expect(event?.logId).toBe("foreign");
  expect(event?.pending).toBeUndefined();
});

it("keeps an unpaid recovered duplicate queued after another subscription pays", async () => {
  const { t, apply, row, sell } = await setup();
  await apply("A", "retrying");
  await t.mutation(jobs.applySubscription, {
    subscription: { id: "B", status: "retrying", planId: "pos", updatedAt: now },
    recovered: { subscriptionId: "B", linkId: "link" },
  });
  await expect(sell()).rejects.toThrow("vencida");
  await apply("A", "active", now + 1, monthEnd);
  expect((await row())?.rebillCancelIds).toEqual(["B"]);
  const calls = rebill((_, method) => remote("B", method === "PATCH" ? "cancelled" : "active"));
  await t.action(jobs.runCleanup, { orgId });
  expect(calls.mock.calls.some(([, init]) => init.method === "PATCH")).toBe(true);
  expect(await row()).toMatchObject({ rebillSubscriptionId: "A", rebillCancelIds: [] });
});

it("keeps a legacy duplicate protected when a new checkout candidate arrives", async () => {
  const { t, row, apply } = await setup();
  await apply("A", "retrying");
  const before = (await row())!;
  await t.run((ctx) => ctx.db.patch(before._id, { rebillCancelIds: ["B"] }));
  await apply("C", "retrying");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const calls = rebill((path) => remote(path.split("/").at(-1)!, "processing"));
  await t.action(jobs.runCleanup, { orgId });
  expect(calls.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "GET"]);
  expect((await row())?.rebillCancelIds).toEqual(["B", "C"]);
});

it("extends only the paid period when a tied renewal arrives after cancellation", async () => {
  const { row, apply, sell } = await setup();
  await apply("A", "cancelled", now, now - day);
  const cancelled = await row();
  await apply("A", "active", now, monthEnd);
  expect(await row()).toEqual({ ...cancelled, paidThrough: monthEnd });
  await sell();
});
