import { defineTestApp } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as billing from "../../convex/billing";
import * as http from "../../convex/http";
import schema from "../../convex/schema";
import { paidMonthEndsAt, subscriptionAccess } from "./subscription";

const { createTest, internal, api } = defineTestApp({ schema }).defineModules({ billing, http });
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
  vi.stubEnv("APP_URL", undefined);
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

it("grants only the selected business access beyond its trial and restores the original dates", async () => {
  const t = createTest();
  const admin = t.withIdentity({ org_id: orgId, org_role: "org:admin" });
  const cashier = t.withIdentity({ org_id: orgId, org_role: "org:member" });
  const other = t.withIdentity({ org_id: "other", org_role: "org:admin" });
  await expect(t.mutation(jobs.setComplimentary, { orgId, enabled: true })).rejects.toThrow(
    "No existe",
  );
  await admin.mutation(api.billing.start);
  await other.mutation(api.billing.start);
  const original = await cashier.query(api.billing.status);
  await t.mutation(jobs.setComplimentary, { orgId, enabled: true });
  const { state } = await cashier.query(api.billing.status);
  expect(subscriptionAccess(state!, now).reason).toBe("complimentary");
  vi.setSystemTime(now + 365 * day);
  expect(subscriptionAccess(state!, Date.now())).toEqual({ allowed: true, reason: "complimentary" });
  await t.run((ctx) => billing.requireSubscription(ctx, orgId));
  await expect(t.run((ctx) => billing.requireSubscription(ctx, "other"))).rejects.toThrow("vencida");
  expect((await other.query(api.billing.status)).state?.complimentary).toBeUndefined();
  await expect(admin.action(api.billing.createCheckout)).rejects.toThrow("ya tiene");
  await expect(admin.action(api.billing.createCardChange)).rejects.toThrow("gratuita");
  expect(fetch).not.toHaveBeenCalled();
  await t.mutation(jobs.setComplimentary, { orgId, enabled: false });
  expect(await cashier.query(api.billing.status)).toEqual(original);
  await expect(t.run((ctx) => billing.requireSubscription(ctx, orgId))).rejects.toThrow("vencida");
});

it.each(["active", "retrying"])("requires cancellation before granting access (%s)", async (status) => {
  const { t, apply, row } = await setup();
  await apply("A", status, now, monthEnd);
  await expect(t.mutation(jobs.setComplimentary, { orgId, enabled: true })).rejects.toThrow(
    "Cancelá primero",
  );
  expect((await row())?.complimentary).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("retires open and in-flight checkouts and queues late subscriptions for cancellation", async () => {
  const { t, row, apply, sell, drain } = await setup();
  const deleted: string[] = [];
  rebill((path, method) => {
    if (method === "DELETE") deleted.push(path);
    return {};
  });
  await t.mutation(jobs.setComplimentary, { orgId, enabled: true });
  await t.mutation(jobs.setComplimentary, { orgId, enabled: true });
  const link = await t.mutation(jobs.setPaymentLink, {
    orgId,
    id: "new",
    url: "https://pay.rebill.com/shop/new",
    reference: "new.ref",
  });
  expect(link).toBeNull();
  await drain();
  expect([...new Set(deleted)].sort()).toEqual(["/payment-links/link", "/payment-links/new"]);
  expect((await row())?.rebillPaymentLinkUrl).toBeUndefined();
  await apply("late", "active", now, monthEnd);
  expect(await row()).toMatchObject({
    complimentary: true,
    status: "trialing",
    rebillCancelIds: ["late"],
  });
  await sell();
});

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
  const create = rebill(() => ({ id: "link", url: "https://pay.rebill.com/shop/link" }));
  const url = await admin.action(api.billing.createCheckout);
  expect(JSON.parse(String(create.mock.calls[0]![1].body))).not.toHaveProperty("redirectUrls");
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

it("keeps expected billing and permission rejections out of Sentry", async () => {
  vi.stubEnv("SENTRY_DSN", "https://public@example.org/42");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const t = createTest();
  const member = t.withIdentity({ org_id: orgId, org_role: "org:member" });
  const admin = t.withIdentity({ org_id: orgId, org_role: "org:admin" });
  await expect(member.action(api.billing.createCheckout)).rejects.toThrow("administrador");
  await expect(admin.action(api.billing.createCardChange)).rejects.toThrow("todavía no tiene");
  await expect(admin.action(api.billing.cancel)).rejects.toThrow("para cancelar");
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", { orgId, trialEndsAt: now, status: "active" }),
  );
  await expect(admin.action(api.billing.createCheckout)).rejects.toThrow("ya tiene");
  expect(fetch).not.toHaveBeenCalled();
});

async function hostedCheckout() {
  const t = createTest();
  vi.stubEnv("APP_URL", "https://pos.example.com/");
  vi.stubEnv("CONVEX_SITE_URL", "https://some.convex.site");
  const create = rebill(() => ({ id: "link", url: "https://pay.rebill.com/shop/link" }));
  const admin = t.withIdentity({ org_id: orgId, org_role: "org:admin" });
  const checkout = new URL(await admin.action(api.billing.createCheckout));
  const { redirectUrls } = JSON.parse(String(create.mock.calls[0]![1].body));
  expect(redirectUrls.approved).toEqual(redirectUrls.rejected);
  const callback = new URL(redirectUrls.approved);
  expect(callback.origin).toBe("https://some.convex.site");
  expect(callback.searchParams.get("token")).toBeTruthy();
  const posCheckout = checkout.searchParams.get("posCheckout");
  const charge = { ...payment("A"), metadata: { posCheckout } };
  const visit = () => t.fetch(callback.pathname + callback.search);
  const row = () => t.query(jobs.rowOf, { orgId });
  // Let each paced lookup finish before the delayed recheck becomes due.
  const drain = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(500));
  return { t, charge, visit, row, drain };
}

it("finds and cancels a late payment after a grant without a return or webhook", async () => {
  const { t, charge, row, drain } = await hostedCheckout();
  const cancelled: string[] = [];
  const searches: string[] = [];
  let indexed = false;
  rebill((path, method, body) => {
    if (method === "DELETE") return {};
    if (path === "/payments/search") {
      const { filters, pagination } = JSON.parse(body);
      if (filters.subscriptionId) return { records: [charge] };
      searches.push(filters.createdAt.startDate);
      if (indexed && !pagination.offset) {
        return { records: [payment("unrelated", "other")], pagination: { hasNextPage: true } };
      }
      return { records: indexed ? [charge] : [], pagination: { hasNextPage: false } };
    }
    if (method === "PATCH") cancelled.push(path);
    return remote("A", method === "PATCH" ? "cancelled" : "active");
  });
  vi.setSystemTime(now + day);
  await t.mutation(jobs.setComplimentary, { orgId, enabled: true });
  await drain();
  expect((await row())?.rebillDeleteLinkIds).toEqual([]);
  const daily = async (days: number) => {
    vi.setSystemTime(now + days * day);
    await t.mutation(jobs.syncAll, {});
    await drain();
  };
  await daily(2);
  expect(cancelled).toEqual([]);
  indexed = true;
  await daily(3);
  expect(cancelled).toEqual(["/subscriptions/A"]);
  expect(searches).toEqual(Array(3).fill(iso(now - 60_000)));
  expect(await row()).toMatchObject({ complimentary: true, status: "trialing", rebillCancelIds: [] });
  expect((await row())?.rebillSubscriptionId).toBeUndefined();
  await daily(40);
  expect(searches).toHaveLength(5);
  await daily(41);
  expect(searches).toHaveLength(5);
  expect(cancelled).toEqual(["/subscriptions/A"]);
});

it("keeps searching after an exhausted sync without closing a replacement checkout", async () => {
  const { t, row, drain } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  let processing = true;
  const cancelled: string[] = [];
  rebill((path, method, body) => {
    if (method === "DELETE") return {};
    if (path === "/payments/search") {
      const { filters, pagination } = JSON.parse(body);
      if (filters.subscriptionId) return { records: [payment("late")] };
      // The replacement checkout's search cannot see the earlier payment.
      if (Date.parse(filters.createdAt.startDate) > now || pagination.offset) {
        return { records: [], pagination: { hasNextPage: false } };
      }
      const first = { ...payment("late"), status: processing ? "pending" : "approved" };
      return { records: [first], pagination: { hasNextPage: true } };
    }
    if (method === "PATCH") {
      cancelled.push(path);
      return remote("late", "cancelled");
    }
    return remote("late", processing ? "processing" : "active");
  });
  await t.mutation(jobs.setComplimentary, { orgId, enabled: true });
  await drain();
  vi.setSystemTime(now + day);
  await t.mutation(jobs.setComplimentary, { orgId, enabled: false });
  await t.mutation(jobs.setPaymentLink, {
    orgId,
    id: "new",
    url: "https://pay.rebill.com/shop/new",
    reference: "new.ref",
  });
  vi.setSystemTime(monthEnd + day);
  await t.mutation(jobs.syncAll, {});
  await drain();
  expect(cancelled).toEqual([]);
  processing = false;
  vi.setSystemTime(monthEnd + 2 * day);
  await t.mutation(jobs.syncAll, {});
  await drain();
  expect(cancelled).toEqual(["/subscriptions/late"]);
  expect(await row()).toMatchObject({ rebillPaymentLinkId: "new", status: "trialing" });
});

it("reports a failed return lookup only on the final pass, including later pages", async () => {
  const { visit, drain } = await hostedCheckout();
  vi.stubEnv("SENTRY_DSN", "https://public@example.org/42");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reports: string[] = [];
  let searches = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (new URL(url).hostname === "example.org") {
      reports.push(String(init.body));
      return new Response("ok");
    }
    if (++searches === 2) {
      return Response.json({ records: [payment("B", "other")], pagination: { hasNextPage: true } });
    }
    throw new Error("Provider unavailable");
  });
  await visit();
  await drain();
  expect(searches).toBe(3);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toContain("billing.discoverPayments.retries");
});

it("verifies a signed-out checkout return without a webhook and ignores replays", async () => {
  const { t, charge, visit, row, drain } = await hostedCheckout();
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId: "other",
      status: "trialing",
      trialEndsAt: 0,
      rebillPaymentLinkId: "other",
    }),
  );
  const calls = rebill((path, method, body) => {
    if (method === "DELETE") return {};
    if (method === "GET") return remote(path.split("/").at(-1)!, "active");
    const { filters, pagination } = JSON.parse(body);
    if (filters.subscriptionId) return { records: [charge] };
    if (!pagination.offset) {
      return { records: [payment("B", "other")], pagination: { hasNextPage: true } };
    }
    return { records: [charge], pagination: { hasNextPage: false } };
  });
  const response = await visit();
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("https://pos.example.com/billing/return");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  await visit();
  await drain();
  expect(await row()).toMatchObject({
    status: "active",
    rebillSubscriptionId: "A",
    paidThrough: monthEnd,
  });
  expect((await t.query(jobs.rowOf, { orgId: "other" }))?.status).toBe("trialing");
  expect(calls.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/v3/payments/search",
    "/v3/payments/search",
    "/v3/subscriptions/A",
    "/v3/payments/search",
    "/v3/payment-links/link",
  ]);
  await visit();
  await drain();
  expect(calls).toHaveBeenCalledTimes(5);
});

it("gives forged returns the same destination without scheduling provider work", async () => {
  const { t, row, drain } = await hostedCheckout();
  const before = await row();
  const calls = rebill(() => ({}));
  const response = await t.fetch(
    "/billing/return?token=00000000-0000-4000-8000-000000000000&status=approved&next=https://other.example",
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("https://pos.example.com/billing/return");
  await drain();
  expect(await row()).toEqual(before);
  expect(calls).not.toHaveBeenCalled();
});

it("rechecks an open checkout when the payment is indexed after the redirect", async () => {
  const { charge, visit, row, drain } = await hostedCheckout();
  let searches = 0;
  rebill((_, method, body) => {
    if (method === "GET") return remote("A", "active");
    if (method === "DELETE") return {};
    if (JSON.parse(body).filters.subscriptionId) return { records: [charge] };
    return { records: ++searches === 1 ? [] : [charge], pagination: { hasNextPage: false } };
  });
  await visit();
  await drain();
  expect(searches).toBe(2);
  expect((await row())?.status).toBe("active");
});

it("keeps a rejected checkout unpaid and can verify a later success on the same link", async () => {
  const { charge, visit, row, drain } = await hostedCheckout();
  let approved = false;
  rebill((_, method, body) => {
    if (method === "GET") return remote("A", approved ? "active" : "retrying");
    if (method === "DELETE") return {};
    if (JSON.parse(body).filters.subscriptionId) return { records: approved ? [charge] : [] };
    return {
      records: [{ ...charge, status: "rejected" }],
      pagination: { hasNextPage: false },
    };
  });
  await visit();
  await drain();
  expect(await row()).toMatchObject({ status: "past_due", rebillSubscriptionId: "A" });
  expect((await row())?.paidThrough).toBeUndefined();
  approved = true;
  await visit();
  await drain();
  expect(await row()).toMatchObject({ status: "active", paidThrough: monthEnd });
});

it("accepts a webhook while the browser lookup is in flight without applying twice", async () => {
  const { t, charge, visit, row, drain } = await hostedCheckout();
  const calls = rebill(async (_, method, body) => {
    if (method === "GET") return remote("A", "active");
    if (method === "DELETE") return {};
    if (JSON.parse(body).filters.subscriptionId) return { records: [charge] };
    await t.action(jobs.syncSubscription, { rebillSubscriptionId: "A" });
    return { records: [charge], pagination: { hasNextPage: false } };
  });
  await visit();
  await drain();
  expect((await row())?.status).toBe("active");
  expect(calls.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "POST", "DELETE"]);
});

it("applies a paid return when a late webhook claims the subscription during sync", async () => {
  const { t, charge, visit, row, drain } = await hostedCheckout();
  const unpaidWebhook = () =>
    t.mutation(jobs.applySubscription, {
      rebillPaymentLinkId: "link",
      subscription: { id: "A", status: "retrying", updatedAt: now },
    });
  let searches = 0;
  rebill(async (_, method, body) => {
    if (method === "DELETE") return {};
    if (method === "GET") {
      // The final return pass queued A before this older webhook landed.
      await unpaidWebhook();
      return remote("A", "active", now + 1);
    }
    if (JSON.parse(body).filters.subscriptionId) return { records: [charge] };
    return { records: ++searches === 1 ? [] : [charge], pagination: { hasNextPage: false } };
  });
  await visit();
  await drain();
  expect(await row()).toMatchObject({ status: "active", paidThrough: monthEnd });
  await unpaidWebhook();
  expect(await row()).toMatchObject({ status: "active", paidThrough: monthEnd });
});

it("bounds both searches for a valid return with no matching payment", async () => {
  const { visit, row, drain } = await hostedCheckout();
  const calls = rebill(() => ({
    records: [payment("A")], // Missing the checkout reference issued for this link.
    pagination: { hasNextPage: true },
  }));
  await visit();
  await visit();
  await drain();
  expect(calls).toHaveBeenCalledTimes(6);
  expect((await row())?.rebillSubscriptionId).toBeUndefined();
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

it("pages all daily queues within transaction limits and spaces every provider job", async () => {
  const t = createTest({ transactionLimits: { functionsScheduled: 101, documentsRead: 102 } });
  const count = 107;
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      const subscriptionId = await ctx.db.insert("subscriptions", {
        orgId: String(i),
        trialEndsAt: 0,
        status: "active",
        rebillSubscriptionId: `s${i}`,
        rebillDeleteLinkIds: [`link${i}`],
      });
      await ctx.db.insert("rebillUsedLinks", {
        linkId: `closed${i}`,
        subscriptionId,
        recoverFrom: now - day,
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
        args.closed?.linkId ??
          args.orgId ??
          (args.eventId ? "event:" : "sync:") + args.rebillSubscriptionId,
      );
    }
    if (!next) break;
    page = next.args[0];
    vi.setSystemTime(next.scheduledTime);
  } while (scheduled.length <= 4 * count);
  expect(scheduled).toHaveLength(count * 4);
  for (let i = 0; i < count; i++) {
    expect(scheduled).toContain(`closed${i}`);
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
