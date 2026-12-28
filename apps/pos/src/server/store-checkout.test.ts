import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { defineTestApp } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import * as http from "../../convex/http";
import * as products from "../../convex/products";
import * as returns from "../../convex/returns";
import schema from "../../convex/schema";
import * as store from "../../convex/store";
import * as storefront from "../../convex/storefront";
import * as storePayments from "../../convex/storePayments";
import * as storeServer from "../../convex/storeServer";
import { STORE_ORDER_TTL_MS, webhookPath } from "../lib/store";
import { cartAuthorization, sealStoreSecret, readStoreSecret } from "./store-credentials";

const { api, internal, createTest } = defineTestApp({ schema }).defineModules({
  http,
  products,
  returns,
  store,
  storefront,
  storePayments,
  storeServer,
});
const secret = "test-key-".repeat(5);
const webhookKey = "signed-for-shop";
const orgId = "shop";
const now = Date.parse("2026-12-22T10:00:00.000-03:00");
const slug = "kiosco";
const buyer = { name: "Ana Pérez", email: "ana@example.com", phone: "11 5555-1234" };
const checkoutId = "ORD01EXAMPLE00000000000000001";
const otherId = "ORD01EXAMPLE00000000000000002";
const checkoutUrl = "https://www.mercadopago.com.ar/checkout";
const created = (id = checkoutId) =>
  Response.json({ id, checkout_url: checkoutUrl + "/" + id });
const settings = { slug, name: "Kiosco", enabled: true, catalog: "all" as const };
const paginationOpts = { numItems: 10, cursor: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
  vi.stubEnv("STORE_SERVER_SECRET", secret);
  vi.stubEnv("CONVEX_SITE_URL", "https://pos-test.convex.site");
  vi.stubEnv("SENTRY_DSN", undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup(quantity = 1, ordered = 1) {
  const t = createTest();
  const admin = t.withIdentity({ subject: "ana", org_id: orgId, org_role: "org:admin" });
  const member = t.withIdentity({ subject: "juan", org_id: orgId, org_role: "org:member" });
  const other = t.withIdentity({ subject: "other", org_id: "other", org_role: "org:admin" });
  const storeId = await admin.mutation(api.store.saveStore, {
    ...settings,
    mercadoPagoAccessToken: sealStoreSecret(secret, orgId, "token", "seller"),
    mercadoPagoAccount: { id: "1234", test: false },
    mercadoPagoWebhookSecret: sealStoreSecret(secret, orgId, "webhook", webhookKey),
  });
  const productId = await t.run((ctx) =>
    ctx.db.insert("products", {
      orgId,
      name: "Pan",
      barcode: "1234",
      unitPriceCents: 5000,
      costPriceCents: 3500,
      stockQuantity: quantity,
    }),
  );
  const provider = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("Unexpected provider request"));
  vi.stubGlobal("fetch", provider);
  const input = {
    slug,
    buyer,
    quotedTotalCents: 5000 * ordered,
    authorization: cartAuthorization(secret),
    origin: "https://pos.sur.uno",
    token: randomBytes(32).toString("hex"),
    clientKey: "127.0.0.1",
    items: [{ productId, quantity: ordered }],
  };
  const place = async (overrides: Partial<typeof input> = {}) => {
    const link = await t.action(api.storePayments.place, { ...input, ...overrides });
    return { orderId: link.orderId as Id<"storeOrders">, token: link.token };
  };
  const link = await place();
  const { orderId } = link;
  const open = () => t.action(api.storePayments.checkout, link);
  const start = async () => {
    provider.mockResolvedValueOnce(created());
    expect(await open()).toBe(checkoutUrl + "/" + checkoutId);
  };
  const read = () => t.query(api.storefront.order, link);
  const stock = () => t.run((ctx) => ctx.db.get(productId));
  const row = () => t.run((ctx) => ctx.db.get(orderId));
  const sales = () => t.run((ctx) => ctx.db.query("sales").collect());
  const review = () => admin.query(api.store.listOrdersToReview, { paginationOpts });
  const orders = () => admin.query(api.store.listOrders, { paginationOpts });
  const response = (status: string, extra: Record<string, unknown> = {}) =>
    Response.json({
      id: checkoutId,
      external_reference: orderId,
      status,
      total_amount: (50 * ordered).toFixed(2),
      currency: "ARS",
      last_updated_date: new Date(Date.now()).toISOString(),
      ...extra,
    });
  const sync = async (status: string, extra: Record<string, unknown> = {}) => {
    provider.mockResolvedValueOnce(response(status, extra));
    await t.action(api.storePayments.sync, link);
  };
  const hook = (id = checkoutId, key = webhookKey) => {
    const digest = createHmac("sha256", key)
      .update(`id:${id.toLowerCase()};request-id:delivery;ts:123;`)
      .digest("hex");
    return t.fetch(`${webhookPath(storeId)}&type=order&data.id=${id}`, {
      method: "POST",
      headers: { "x-signature": `ts=123,v1=${digest}`, "x-request-id": "delivery" },
      body: JSON.stringify({ type: "order", data: { id, status: "processed" } }),
    });
  };
  const refund = {
    orderId,
    paymentId: checkoutId,
    restock: true,
    operationId: randomUUID(),
  };
  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    await t.finishInProgressScheduledFunctions();
  };
  return {
    t,
    admin,
    member,
    other,
    storeId,
    provider,
    productId,
    link,
    orderId,
    refund,
    tick,
    open,
    start,
    read,
    stock,
    row,
    sales,
    review,
    orders,
    response,
    hook,
    place,
    sync,
  };
}

it("reserves the last unit exactly once and protects the buyer's link", async () => {
  const { t, productId, place, link, read, stock, admin, storeId, sales, provider } =
    await setup();
  expect(await place()).toEqual(link);
  await expect(place({ token: randomBytes(32).toString("hex") })).rejects.toThrow("agotó");
  await expect(place({ authorization: secret })).rejects.toThrow("No autorizado");
  expect(await t.query(api.storefront.order, { ...link, token: "wrong" })).toBeNull();
  await expect(
    t.action(api.storePayments.checkout, { ...link, token: "wrong" }),
  ).rejects.toThrow();
  expect(provider).not.toHaveBeenCalled();
  expect(await read()).toMatchObject({ state: "unpaid", canPay: true, totalCents: 5000 });
  expect(await read()).not.toHaveProperty("checkoutUrl");
  expect(await stock()).toMatchObject({ storeReserved: 1, stockQuantity: 1 });
  expect(await t.query(api.storefront.product, { slug, productId })).toMatchObject({
    available: 0,
  });
  expect(await admin.query(api.store.getStore)).toMatchObject({
    webhookUrl: "https://pos-test.convex.site" + webhookPath(storeId),
  });
  await expect(admin.mutation(api.products.removeProduct, { id: productId })).rejects.toThrow(
    "store-reservation",
  );
  expect(await sales()).toEqual([]);
});

it("records one ticket, stock movement and rollup across the webhook, buyer and split transactions", async () => {
  const { t, start, provider, response, sync, hook, sales, stock, read, orderId, open } =
    await setup();
  await start();
  const split = {
    total_paid_amount: "50.00",
    transactions: { payments: [{ amount: "20.00" }, { amount: "30.00" }] },
  };
  provider.mockResolvedValueOnce(response("processed", split));
  expect((await hook()).status).toBe(200);
  await sync("processed", split);
  await sync("processing");
  await expect(open()).rejects.toThrow();
  expect(await read()).toMatchObject({ state: "paid", canPay: false });
  expect((await stock())?.stockQuantity).toBe(0);
  expect((await stock())?.storeReserved).toBeUndefined();
  expect(await sales()).toMatchObject([
    {
      storeOrderId: orderId,
      totalCents: 5000,
      paymentMethod: "other",
      items: [{ quantity: 1, unitCostCents: 3500 }],
    },
  ]);
  expect(await t.run((ctx) => ctx.db.query("stockMovements").collect())).toHaveLength(1);
  expect(await t.run((ctx) => ctx.db.query("dailyTotals").collect())).toHaveLength(1);
});

it("rejects unsigned, tampered or unrelated results before crediting anything", async () => {
  const { t, storeId, link, provider, start, response, hook, sales } = await setup();
  await start();
  expect(
    (
      await t.fetch(webhookPath(storeId) + "&type=order&data.id=" + checkoutId, {
        method: "POST",
      })
    ).status,
  ).toBe(401);
  expect((await hook(checkoutId, "wrong")).status).toBe(401);
  expect(provider).toHaveBeenCalledTimes(1);
  provider.mockResolvedValueOnce(response("processed", { id: otherId }));
  expect((await hook(otherId)).status).toBe(200);
  provider.mockResolvedValueOnce(response("created"));
  await t.action(api.storePayments.sync, { ...link, checkoutId: otherId });
  expect(String(provider.mock.calls.at(-1)?.[0])).toContain("/v1/orders/" + checkoutId);
  provider.mockResolvedValueOnce(response("processed", { external_reference: "unrelated" }));
  expect((await hook()).status).toBe(200);
  expect(await sales()).toHaveLength(0);
});

it.each([
  ["processing", {}, "processing"],
  ["action_required", {}, "processing"],
  ["processed", { total_amount: "51.00" }, "review"],
  ["processed", { total_paid_amount: "49.00" }, "review"],
  ["processed", { currency: "USD" }, "review"],
  ["processed", { status_detail: "partially_refunded" }, "review"],
  ["other", {}, "review"],
] as const)("blocks another checkout after %s %j", async (status, extra, state) => {
  const { provider, response, start, read, open, sales, review } = await setup();
  await start();
  provider.mockResolvedValueOnce(response(status, extra));
  await expect(open()).rejects.toThrow();
  expect(await read()).toMatchObject({ canPay: false, state });
  await expect(open()).rejects.toThrow();
  expect(provider).toHaveBeenCalledTimes(2);
  expect(await sales()).toHaveLength(0);
  expect((await review()).page).toHaveLength(state === "review" ? 1 : 0);
});

it("reuses a payable checkout, replaces a failed one and never reopens a paid one", async () => {
  const { start, open, provider, response, read, row, sales } = await setup();
  await start();
  provider.mockResolvedValueOnce(response("created"));
  expect(await open()).toBe(checkoutUrl + "/" + checkoutId);
  provider.mockResolvedValueOnce(response("failed")).mockResolvedValueOnce(created(otherId));
  expect(await open()).toBe(checkoutUrl + "/" + otherId);
  expect((await row())?.checkouts?.map((entry) => entry.status)).toEqual(["failed", "created"]);
  provider.mockResolvedValueOnce(response("processed", { id: otherId }));
  await expect(open()).rejects.toThrow();
  expect((await read())?.state).toBe("paid");
  expect(await sales()).toHaveLength(1);
  expect(provider.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2);
});

it("lets two tabs finish opening the same checkout only while it is still payable", async () => {
  const { t, orderId, row, sync } = await setup();
  const key = randomUUID();
  const begin = (key: string) =>
    t.mutation(internal.storeServer.beginCheckout, { orderId, key });
  expect(await begin(key)).toMatchObject({ opening: { key } });
  expect(await begin(randomUUID())).toMatchObject({ opening: { key } });
  const attach = (url: string) =>
    t.mutation(internal.storeServer.attachCheckout, { orderId, key, checkoutId, url });
  expect(await attach(checkoutUrl)).toBe(checkoutUrl);
  expect(await attach("different")).toBe(checkoutUrl);
  expect((await row())?.checkouts).toHaveLength(1);
  await sync("processing");
  expect(await attach(checkoutUrl)).toBeNull();
  await sync("processed");
  expect(await attach(checkoutUrl)).toBeNull();
});

it("recovers creation failures on the same private order with the same POST body and key", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { start, open, provider, read, stock } = await setup();
  provider.mockRejectedValueOnce(new Error("connection lost"));
  await expect(open()).rejects.toThrow();
  expect(await read()).toMatchObject({ canPay: true, state: "unpaid" });
  vi.setSystemTime(now + 90_000);
  await start();
  const [first, second] = provider.mock.calls.map(([, request]) => ({
    body: request?.body,
    key: new Headers(request?.headers).get("x-idempotency-key"),
  }));
  expect(first?.key).toBeTruthy();
  expect(second).toEqual(first);
  expect((await stock())?.storeReserved).toBe(1);
});

it("expires an abandoned reservation once and leaves the physical ledger untouched", async () => {
  const { t, stock, read, tick, place, orderId } = await setup();
  await tick(STORE_ORDER_TTL_MS + 1000);
  expect(await read()).toMatchObject({ state: "expired", canPay: false });
  expect((await stock())?.storeReserved).toBeUndefined();
  expect((await stock())?.stockQuantity).toBe(1);
  await place({ token: randomBytes(32).toString("hex") });
  await t.mutation(internal.storeServer.expire, { orderId });
  expect((await stock())?.storeReserved).toBe(1);
  expect(await t.run((ctx) => ctx.db.query("stockMovements").collect())).toEqual([]);
});

it("holds the last unit until the expiry check discovers an on-time payment", async () => {
  const { t, orderId, start, tick, provider, response, place, stock, read, sales } =
    await setup();
  await start();
  provider.mockResolvedValueOnce(response("created"));
  await tick(61_000);
  const paid = response("processed");
  provider
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(paid);
  vi.setSystemTime(now + STORE_ORDER_TTL_MS + 1000);
  await t.mutation(internal.storeServer.expire, { orderId });
  expect((await stock())?.storeReserved).toBe(1);
  await expect(place({ token: "3".repeat(64) })).rejects.toThrow("agotó");
  await tick(10);
  expect((await read())?.state).toBe("paid");
  expect((await stock())?.storeReserved).toBeUndefined();
  expect((await stock())?.stockQuantity).toBe(0);
  expect(await sales()).toHaveLength(1);
});

it.each(["created", "processing", "action_required"])(
  "holds stock while an expired %s checkout is unresolved and releases it once on closure",
  async (status) => {
    const { t, orderId, start, sync, stock, read, place, review } = await setup();
    await start();
    await sync(status);
    vi.setSystemTime(now + STORE_ORDER_TTL_MS + 1000);
    await t.mutation(internal.storeServer.expire, { orderId });
    expect(await read()).toMatchObject({ state: "processing", canPay: false });
    expect((await review()).page[0]).toMatchObject({ canRefresh: true, canClose: false });
    expect((await stock())?.storeReserved).toBe(1);
    await sync("canceled");
    expect((await read())?.state).toBe("expired");
    expect((await review()).page).toEqual([]);
    expect((await stock())?.storeReserved).toBeUndefined();
    await place({ token: "3".repeat(64) });
    await sync("canceled");
    expect((await stock())?.storeReserved).toBe(1);
  },
);

it.each([true, false])(
  "rechecks inventory for late payment, replacement hold = %s",
  async (replaced) => {
    const { t, stock, start, read, sync, place, orderId, sales, review } = await setup();
    await start();
    vi.setSystemTime(now + STORE_ORDER_TTL_MS + 1);
    await t.mutation(internal.storeServer.expire, { orderId });
    await sync("canceled");
    if (replaced) await place({ token: randomBytes(32).toString("hex") });
    await sync("processed");
    expect((await read())?.state).toBe(replaced ? "review" : "paid");
    expect(await sales()).toHaveLength(replaced ? 0 : 1);
    expect((await review()).page).toHaveLength(replaced ? 1 : 0);
    expect((await stock())?.stockQuantity).toBe(replaced ? 1 : 0);
    expect((await stock())?.storeReserved).toBe(replaced ? 1 : undefined);
  },
);

it("never converts a payment to a sale when a register has just taken the unit", async () => {
  const { t, start, productId, sync, stock, sales, review } = await setup();
  await start();
  await t.run((ctx) => ctx.db.patch(productId, { stockQuantity: 0 }));
  await sync("processed");
  await sync("processed");
  expect(await sales()).toHaveLength(0);
  expect((await stock())?.stockQuantity).toBe(0);
  expect((await review()).page[0]?.state).toBe("review");
});

it.each(["cash", "transfer", "cancel"] as const)(
  "closes online payment before %s",
  async (method) => {
    const { admin, member, other, orderId, start, read, sales, provider, response, stock } =
      await setup();
    await start();
    const args = { orderId, method };
    await expect(member.action(api.storePayments.close, args)).rejects.toThrow();
    await expect(other.action(api.storePayments.close, args)).rejects.toThrow();
    expect(provider).toHaveBeenCalledTimes(1);
    provider
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(response("canceled"));
    await admin.action(api.storePayments.close, args);
    expect(String(provider.mock.calls[1]![0])).toMatch(/\/cancel$/);
    expect((await read())?.state).toBe(method === "cancel" ? "cancelled" : "paid");
    expect((await stock())?.storeReserved).toBeUndefined();
    expect((await stock())?.stockQuantity).toBe(method === "cancel" ? 1 : 0);
    if (method === "cancel") expect(await sales()).toHaveLength(0);
    else {
      expect(await sales()).toMatchObject([{ paymentMethod: method, createdBy: "ana" }]);
      await member.mutation(api.store.setPickedUp, { orderId, pickedUp: true });
      expect((await read())?.pickedUp).toBe(true);
    }
    await expect(admin.action(api.storePayments.close, args)).rejects.toThrow();
  },
);

it("a real approval wins when it races an administrator collecting cash", async () => {
  const { admin, orderId, start, provider, response, sales } = await setup();
  await start();
  provider
    .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(response("processed"));
  await expect(
    admin.action(api.storePayments.close, { orderId, method: "cash" }),
  ).rejects.toThrow();
  expect(await sales()).toMatchObject([{ paymentMethod: "other" }]);
});

it("scopes credentials to their business and field, and requires signed notifications to open", async () => {
  const { other, admin, member, storeId } = await setup();
  const sealed = sealStoreSecret(secret, orgId, "token", "seller");
  expect(readStoreSecret(secret, orgId, "token", sealed)).toBe("seller");
  expect(() => readStoreSecret(secret, "other", "token", sealed)).toThrow();
  expect(() => readStoreSecret(secret, orgId, "webhook", sealed)).toThrow();
  expect(await member.query(api.store.getStore)).not.toHaveProperty("mercadoPagoAccessToken");
  expect(await other.query(api.store.getStore)).toBeNull();
  await expect(
    admin.mutation(api.store.saveStore, {
      ...settings,
      mercadoPagoWebhookSecret: null,
    }),
  ).rejects.toThrow("webhook");
  expect((await admin.query(api.store.getStore))?._id).toBe(storeId);
});

it.each(["refunded", "charged_back"])(
  "reflects %s on the receipt and reverses the sale only once",
  async (status) => {
    const { start, sync, read, stock, sales, orders, row, admin, orderId } = await setup();
    await start();
    await sync("processed");
    const details =
      status === "charged_back"
        ? {
            status_detail: "settled",
            transactions: { payments: [{ status, status_detail: "settled", amount: "50" }] },
          }
        : {};
    await sync(status, details);
    await sync(status, details);
    await sync("processed");
    expect(await read()).toMatchObject({ state: status, canPay: false });
    expect((await row())?.returnSaleId).toBeDefined();
    expect((await orders()).page[0]?.saleReturn).toMatchObject({
      restocked: false,
      totalCents: 5000,
    });
    expect(await sales()).toHaveLength(2);
    expect((await stock())?.stockQuantity).toBe(0);
    await expect(
      admin.mutation(api.store.setPickedUp, { orderId, pickedUp: true }),
    ).rejects.toThrow();
  },
);

it("keeps partial refunds in review and declines a full refund, even after another approval read", async () => {
  const { start, sync, read, admin, refund, sales, review } = await setup();
  await start();
  await sync("processed");
  await sync("processed", { status_detail: "partially_refunded", total_refunded_amount: "10" });
  await sync("processed");
  expect(await read()).toMatchObject({ state: "review", canPay: false });
  expect((await review()).page[0]?.payment?.refundedCents).toBe(1000);
  await expect(admin.mutation(api.store.requestRefund, refund)).rejects.toThrow(
    "devolución total",
  );
  expect(await sales()).toHaveLength(1);
});

it.each([423, 503])("retries a %i refund with one key and one restock", async (status) => {
  const {
    start,
    sync,
    admin,
    member,
    other,
    refund,
    read,
    row,
    sales,
    stock,
    tick,
    provider,
    response,
  } = await setup();
  await start();
  await sync("processed");
  await expect(member.mutation(api.store.requestRefund, refund)).rejects.toThrow(
    "administrador",
  );
  await expect(other.mutation(api.store.requestRefund, refund)).rejects.toThrow();
  await admin.mutation(api.store.requestRefund, refund);
  await admin.mutation(api.store.requestRefund, refund);
  await expect(
    admin.mutation(api.store.requestRefund, { ...refund, operationId: randomUUID() }),
  ).rejects.toThrow("en curso");
  await expect(
    admin.mutation(api.returns.recordSaleReturn, {
      saleId: (await row())!.saleId!,
      createdAt: Date.now(),
      restock: true,
      paymentMethod: "other",
      utcOffsetMinutes: -180,
      operationId: randomUUID(),
      lines: [{ line: 0, quantity: 1 }],
    }),
  ).rejects.toThrow("Tienda");
  provider
    .mockResolvedValueOnce(response("processed"))
    .mockResolvedValueOnce(new Response(null, { status }))
    .mockResolvedValueOnce(response("processed"));
  await tick(50);
  expect((await row())?.refundRequest).toMatchObject({ state: "queued", restock: true });
  expect((await read())?.state).toBe("refunding");
  provider
    .mockResolvedValueOnce(response("processed"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response("refunded"));
  await tick(30_100);
  const keys = provider.mock.calls
    .filter(([url]) => String(url).endsWith("/refund"))
    .map(([, init]) => new Headers(init?.headers).get("x-idempotency-key"));
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect((await row())?.refundRequest).toBeUndefined();
  expect((await read())?.state).toBe("refunded");
  await sync("refunded");
  expect((await stock())?.stockQuantity).toBe(1);
  expect(await sales()).toHaveLength(2);
});

it("uses only GET after a refund is accepted, including when confirmation is delayed", async () => {
  const { start, sync, refund, admin, provider, response, tick, read, stock } = await setup();
  await start();
  await sync("processed");
  provider
    .mockResolvedValueOnce(response("processed"))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(response("processed"));
  await admin.mutation(api.store.requestRefund, { ...refund, restock: false });
  await tick(50);
  expect((await read())?.state).toBe("refunding");
  provider.mockResolvedValueOnce(response("refunded"));
  await tick(30_100);
  expect(provider.mock.calls.filter(([url]) => String(url).endsWith("/refund"))).toHaveLength(
    1,
  );
  expect((await read())?.state).toBe("refunded");
  expect((await stock())?.stockQuantity).toBe(0);
});

it("drops the restock choice on a definitive refusal and reports the failure to staff", async () => {
  const { start, sync, admin, refund, read, review, tick, provider, response, stock } =
    await setup();
  await start();
  await sync("processed");
  provider
    .mockResolvedValueOnce(response("processed"))
    .mockResolvedValueOnce(new Response(null, { status: 400 }))
    .mockResolvedValueOnce(response("processed"));
  await admin.mutation(api.store.requestRefund, refund);
  await tick(50);
  expect((await review()).page[0]?.refund?.state).toBe("failed");
  expect((await read())?.state).toBe("paid");
  await sync("refunded");
  expect((await stock())?.stockQuantity).toBe(0);
  expect((await review()).page).toEqual([]);
});

it("a second checkout paid after a replacement can be refunded without touching the ticket", async () => {
  const {
    start,
    open,
    sync,
    admin,
    refund,
    read,
    review,
    tick,
    provider,
    response,
    stock,
    sales,
    hook,
  } = await setup();
  await start();
  provider.mockResolvedValueOnce(response("failed")).mockResolvedValueOnce(created(otherId));
  await open();
  await sync("processed", { id: otherId });
  provider.mockResolvedValueOnce(response("processed"));
  expect((await hook()).status).toBe(200);
  expect((await review()).page[0]?.unmatchedPayments[0]?.id).toBe(checkoutId);
  provider
    .mockResolvedValueOnce(response("processed"))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(response("refunded"));
  await admin.mutation(api.store.requestRefund, refund);
  await tick(50);
  expect((await read())?.state).toBe("paid");
  expect((await review()).page).toEqual([]);
  expect(await sales()).toHaveLength(1);
  expect((await stock())?.stockQuantity).toBe(0);
});

it("can recover a lost reservation response with the original private token only", async () => {
  const { t, link, stock } = await setup();
  expect(await t.query(api.storefront.resume, { slug, token: link.token })).toEqual({
    orderId: link.orderId,
    state: "unpaid",
  });
  expect(await t.query(api.storefront.resume, { slug, token: "8".repeat(64) })).toBeNull();
  expect(
    await t.query(api.storefront.resume, { slug: "unknown", token: link.token }),
  ).toBeNull();
  expect((await stock())?.storeReserved).toBe(1);
});

it("rolls back reservations if the price changed, and enforces a combined per-product cap", async () => {
  const { place, stock, productId } = await setup(2000);
  await expect(place({ token: "1".repeat(64), quotedTotalCents: 100 })).rejects.toThrow(
    "Cambió el total",
  );
  await expect(
    place({
      token: "2".repeat(64),
      items: [
        { productId, quantity: 999 },
        { productId, quantity: 1 },
      ],
      quotedTotalCents: 5_000_000,
    }),
  ).rejects.toThrow("999");
  expect((await stock())?.storeReserved).toBe(1);
});

it("blocks changing sellers during an active order and isolates the old seller's receipts afterwards", async () => {
  const { admin, start, sync, orders, refund, orderId, provider, read } = await setup();
  const replacement = {
    ...settings,
    mercadoPagoAccessToken: sealStoreSecret(secret, orgId, "token", "new-seller"),
    mercadoPagoAccount: { id: "999", test: false },
    mercadoPagoWebhookSecret: sealStoreSecret(secret, orgId, "webhook", "new-key"),
  };
  await expect(admin.mutation(api.store.saveStore, replacement)).rejects.toThrow("pendientes");
  await start();
  await sync("processed");
  await admin.mutation(api.store.saveStore, replacement);
  expect((await read())?.state).toBe("paid");
  expect((await orders()).page[0]).toMatchObject({ otherAccount: true, canRefresh: false });
  await expect(admin.mutation(api.store.requestRefund, refund)).rejects.toThrow("otra cuenta");
  await expect(admin.action(api.storePayments.refresh, { orderId })).rejects.toThrow("pedido");
  expect(provider).toHaveBeenCalledTimes(2);
});

it("keeps checkout credentials out of the buyer and staff projections", async () => {
  const { start, read, admin, link, orders, sync } = await setup();
  await start();
  const buyerOrder = await read();
  expect(JSON.stringify(buyerOrder)).not.toContain(link.token);
  expect(JSON.stringify(buyerOrder)).not.toContain(checkoutUrl);
  expect((await orders()).page[0]?.paymentLink).toContain(link.token);
  await sync("processing");
  expect((await orders()).page[0]?.paymentLink).toBeUndefined();
  expect(await admin.query(api.store.getStore)).not.toHaveProperty("mercadoPagoWebhookSecret");
});

it("shows historical Preferences refunds and extra charges without Orders controls", async () => {
  const { t, orderId, admin, orders, refund } = await setup();
  const payment = { id: "123", status: "approved", amountCents: 5000, currency: "ARS" };
  const extra = { ...payment, id: "456" };
  await t.run((ctx) =>
    ctx.db.patch(orderId, {
      checkouts: undefined,
      collectorId: undefined,
      status: "paid",
      payment: { ...payment, refundedCents: 1000 },
      unmatchedPayments: [extra],
    }),
  );
  const order = (await orders()).page[0]!;
  expect(order).toMatchObject({
    state: "review",
    payment: { ...payment, refundedCents: 1000 },
    unmatchedPayments: [extra],
    canClose: false,
    canRefresh: false,
  });
  expect(order.paymentLink).toBeUndefined();
  await expect(
    admin.mutation(api.store.requestRefund, { ...refund, paymentId: extra.id }),
  ).rejects.toThrow();
  await t.run((ctx) => ctx.db.patch(orderId, { payment }));
  expect((await orders()).page[0]).toMatchObject({ state: "paid", canPickUp: false });
  await expect(
    admin.mutation(api.store.setPickedUp, { orderId, pickedUp: true }),
  ).rejects.toThrow();
});

it("preserves the order's custom host in the return URL and refuses an unrelated store domain", async () => {
  const { admin, place, t, provider } = await setup(3);
  await admin.mutation(api.store.saveStore, { ...settings, domain: "kiosco.example" });
  await expect(
    place({ token: "a".repeat(64), origin: "https://other.example" }),
  ).rejects.toThrow("dirección");
  const custom = await place({
    token: "b".repeat(64),
    slug: "kiosco.example",
    origin: "https://kiosco.example",
  });
  provider.mockResolvedValueOnce(created());
  await t.action(api.storePayments.checkout, custom);
  const body = await new Response(provider.mock.calls[0]?.[1]?.body).json();
  expect(body.config.online.success_url).toBe(
    `https://kiosco.example/order/${custom.orderId}?token=${custom.token}`,
  );
});

it("blocks a stale checkout response after the staff cancelled the order", async () => {
  const { t, orderId, admin, read, sales, stock } = await setup();
  const key = randomUUID();
  await t.mutation(internal.storeServer.beginCheckout, { orderId, key });
  await admin.action(api.storePayments.close, { orderId, method: "cancel" });
  expect(
    await t.mutation(internal.storeServer.attachCheckout, {
      orderId,
      key,
      checkoutId,
      url: checkoutUrl,
    }),
  ).toBeNull();
  expect(await read()).toMatchObject({ state: "cancelled", canPay: false });
  expect((await stock())?.storeReserved).toBeUndefined();
  expect(await sales()).toHaveLength(0);
});

it.each([
  { status_detail: "in_process" },
  { status_detail: "reimbursed" },
  {
    status_detail: "settled",
    transactions: {
      payments: [
        { amount: "20.00", status: "charged_back", status_detail: "settled" },
        { amount: "30.00", status: "processed", status_detail: "accredited" },
      ],
    },
  },
])(
  "does not automatically reverse the whole sale for a disputed or partial chargeback %j",
  async (detail) => {
    const { start, read, sync, review, sales } = await setup();
    await start();
    await sync("processed");
    await sync("charged_back", detail);
    expect(await read()).toMatchObject({ state: "charged_back", canPay: false });
    expect((await review()).page).toHaveLength(1);
    expect(await sales()).toHaveLength(1);
  },
);

it("rechecks a missed webhook without a browser and never charges on a failed lookup", async () => {
  const { start, open, read, tick, provider, response, sales } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await start();
  provider.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(open()).rejects.toThrow();
  expect(provider.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  provider.mockResolvedValueOnce(response("processed"));
  await tick(61_000);
  expect((await read())?.state).toBe("paid");
  expect(await sales()).toHaveLength(1);
});

it("does not send a buyer to pay for a unit no longer on hand", async () => {
  const { t, productId, open, provider } = await setup();
  await t.run((ctx) => ctx.db.patch(productId, { stockQuantity: 0 }));
  await expect(open()).rejects.toThrow("stock");
  expect(provider).not.toHaveBeenCalled();
});

it("checks the currency and amount of a saved, still-open provider checkout", async () => {
  const { start, open, response, provider } = await setup();
  await start();
  provider.mockResolvedValueOnce(response("created", { total_amount: "999" }));
  await expect(open()).rejects.toThrow("importe");
  expect(provider).toHaveBeenCalledTimes(2);
});

it("resumes a stopped refund with the original key and no second request after acceptance", async () => {
  const { t, start, sync, row, admin, member, refund, provider, response, tick, stock } =
    await setup();
  await start();
  await sync("processed");
  await admin.mutation(api.store.requestRefund, refund);
  provider
    .mockResolvedValueOnce(response("processed"))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(response("processed"));
  await tick(50);
  const request = (await row())!.refundRequest!;
  expect(request.state).toBe("submitted");
  const check = {
    orderId: refund.orderId,
    requestedAt: request.requestedAt,
    operationId: refund.operationId,
  };
  await t.mutation(internal.storeServer.checkRefund, check);
  expect((await row())?.refundRequest?.state).toBe("uncertain");
  await expect(
    member.mutation(api.store.resumeRefund, { orderId: refund.orderId }),
  ).rejects.toThrow();
  await admin.mutation(api.store.resumeRefund, { orderId: refund.orderId });
  await t.mutation(internal.storeServer.checkRefund, check);
  expect((await row())?.refundRequest).toMatchObject({
    operationId: refund.operationId,
    restock: true,
    state: "submitted",
  });
  provider.mockResolvedValueOnce(response("refunded"));
  await tick(50);
  expect((await stock())?.stockQuantity).toBe(1);
  expect(provider.mock.calls.filter(([url]) => String(url).endsWith("/refund"))).toHaveLength(
    1,
  );
});

it("retains the ARCA follow-up while a refunded ticket's invoice is pending and after approval", async () => {
  const { t, start, sync, sales, orders, stock, read } = await setup();
  await start();
  await sync("processed");
  const sale = (await sales())[0]!;
  await t.run((ctx) =>
    ctx.db.patch(sale._id, {
      pendingInvoice: { operationId: "invoice", invoiceClass: "C" },
    }),
  );
  await sync("refunded");
  expect((await read())?.state).toBe("refunded");
  expect((await orders()).page[0]?.refundMissing).toBe("pending_invoice");
  await t.run(async (ctx) => {
    const invoiceId = await ctx.db.insert("invoices", {
      orgId,
      createdAt: Date.now(),
      environment: "homologacion",
      cuit: 20123456786,
      pointOfSale: 1,
      voucherType: 11,
      voucherNumber: 1,
      amount: 50,
      currency: "PES",
      status: "approved",
      items: sale.items,
      saleId: sale._id,
    });
    await ctx.db.patch(sale._id, { invoiceId, pendingInvoice: undefined });
  });
  expect((await orders()).page[0]?.refundMissing).toBe("credit_note");
  expect(await sales()).toHaveLength(1);
  expect((await stock())?.stockQuantity).toBe(0);
});

it("does not refund a ticket twice after a partial register return", async () => {
  const { start, sync, admin, sales, orders, refund, stock } = await setup(2, 2);
  await start();
  await sync("processed");
  const sale = (await sales())[0]!;
  await admin.mutation(api.returns.recordSaleReturn, {
    saleId: sale._id,
    createdAt: Date.now(),
    paymentMethod: "cash",
    restock: true,
    operationId: randomUUID(),
    lines: [{ line: 0, quantity: 1 }],
    utcOffsetMinutes: -180,
  });
  await expect(admin.mutation(api.store.requestRefund, refund)).rejects.toThrow("Comprobantes");
  await sync("refunded");
  await sync("refunded");
  expect((await orders()).page[0]?.saleReturn).toMatchObject({
    totalCents: 5000,
    restocked: false,
  });
  expect((await stock())?.stockQuantity).toBe(1);
  expect((await sales()).map((row) => row.totalCents)).toEqual([10000, 5000, 5000]);
});
