"use node";

import { randomUUID, timingSafeEqual } from "node:crypto";
import { reportFailure } from "@arca-sdk/telemetry/convex";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { requireOrg } from "./auth";
import { reportedAction, reportedInternalAction } from "./reportedActions";
import { storeOrderInput } from "./schema";
import { STORE_ORDER_TTL_MS } from "../src/lib/store";
import {
  canPay,
  endedUnpaid,
  isCheckoutId,
  moneyReturned,
  orderState,
  refundable,
} from "../src/lib/store-payments";
import {
  changeCheckout,
  createCheckout,
  getCheckout,
  isValidWebhookSignature,
  MercadoPagoError,
  runMercadoPago,
} from "../src/server/mercadopago";
import { cartAuthorization, readStoreSecret } from "../src/server/store-credentials";

type Store = Doc<"stores">;
type Order = Doc<"storeOrders">;
type Loaded = { order: Order; store: Store };
type Link = { orderId: string; token: string };
const linkArgs = { orderId: v.string(), token: v.string() };

function storeSecret() {
  const value = process.env.STORE_SERVER_SECRET;
  if (!value) throw new Error("Falta configurar STORE_SERVER_SECRET en Convex.");
  return value;
}

function accessToken(store: Store) {
  if (!store.mercadoPagoAccount?.id || !store.mercadoPagoAccessToken) {
    throw new Error("Faltan las credenciales de Mercado Pago.");
  }
  return readStoreSecret(storeSecret(), store.orgId, "token", store.mercadoPagoAccessToken);
}

function matches(value: string, expected: string) {
  const bytes = Buffer.from(value);
  const other = Buffer.from(expected);
  return bytes.length === other.length && timingSafeEqual(bytes, other);
}

/** Only the POS server supplies a trusted client IP and return origin. */
export const place = reportedAction("storePayments.place", {
  args: { ...storeOrderInput, authorization: v.string() },
  handler: async (ctx, { authorization, ...input }): Promise<Link> => {
    if (!matches(authorization, cartAuthorization(storeSecret()))) {
      throw new ConvexError("No autorizado.");
    }
    return ctx.runMutation(internal.storeServer.createOrder, input);
  },
});

async function forBuyer(ctx: ActionCtx, { orderId, token }: Link): Promise<Loaded> {
  const loaded = await ctx.runQuery(internal.storeServer.load, { orderId });
  if (!loaded || !matches(token, loaded.order.accessToken)) {
    throw new ConvexError("No encontramos el pedido.");
  }
  return loaded;
}

async function forStaff(ctx: ActionCtx, orderId: string) {
  const session = await requireOrg(ctx);
  const loaded: Loaded | null = await ctx.runQuery(internal.storeServer.load, { orderId });
  if (!loaded || loaded.order.orgId !== session.orgId) {
    throw new ConvexError("No encontramos el pedido.");
  }
  return { ...loaded, session };
}

/** A provider read and a single transactional writer serve all reconciliation paths. */
async function lookup(
  ctx: ActionCtx,
  store: Store,
  id: string,
  expectedOrderId?: Id<"storeOrders">,
) {
  const collectorId = store.mercadoPagoAccount?.id;
  if (!collectorId) throw new Error("Falta identificar la cuenta de cobro.");
  const result = await runMercadoPago(getCheckout(accessToken(store), id));
  const outcome: string = await ctx.runMutation(internal.storeServer.recordCheckout, {
    storeId: store._id,
    collectorId,
    expectedOrderId,
    ...result,
  });
  if (outcome === "retry" || (expectedOrderId && outcome === "ignored")) {
    throw new Error("No se pudo asociar el checkout al pedido.");
  }
  return { outcome, checkout: result.checkout };
}

const changed = "El pedido cambió. Revisá el estado del pago antes de volver a intentar.";

/**
 * Never hand the browser a saved URL without checking it at Mercado Pago.
 * A lost approval blocks a second payment. A finished, unpaid attempt can
 * be replaced while the original reservation still stands.
 */
export const checkout = reportedAction("storePayments.checkout", {
  args: linkArgs,
  handler: async (ctx, args): Promise<string> => {
    const { order, store } = await forBuyer(ctx, args);
    if (!canPay(orderState(order))) throw new ConvexError(changed);
    const last = order.checkouts?.at(-1);
    if (last?.status === "created") {
      const result = await lookup(ctx, store, last.id, order._id);
      if (result.outcome !== "applied") throw new ConvexError(changed);
    }
    const next = await ctx.runMutation(internal.storeServer.beginCheckout, {
      orderId: order._id,
      checkedId: last?.status === "created" ? last.id : undefined,
      key: randomUUID(),
    });
    if (!next) throw new ConvexError(changed);
    if (next.kind === "reuse") return next.url;
    const { opening } = next;
    const created = await runMercadoPago(
      createCheckout(
        accessToken(store),
        {
          orderId: order._id,
          storeName: opening.storeName,
          buyer: order.buyer,
          lines: order.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            totalCents: item.totalCents ?? item.quantity * item.unitPriceCents,
          })),
          returnUrl: opening.returnUrl,
          durationMs: order.createdAt + STORE_ORDER_TTL_MS - opening.startedAt,
        },
        opening.key,
      ),
    );
    const url = await ctx.runMutation(internal.storeServer.attachCheckout, {
      orderId: order._id,
      key: opening.key,
      checkoutId: created.id,
      url: created.url,
    });
    if (!url) throw new ConvexError(changed);
    return url;
  },
});

/** Return parameters are hints only. Never look up another order's ID. */
export const sync = reportedAction("storePayments.sync", {
  args: { ...linkArgs, checkoutId: v.optional(v.string()) },
  handler: async (ctx, args): Promise<void> => {
    const { order, store } = await forBuyer(ctx, args);
    const returned = order.checkouts?.find((checkout) => checkout.id === args.checkoutId);
    const id = returned?.id ?? order.paidCheckoutId ?? order.checkouts?.at(-1)?.id;
    if (id) await lookup(ctx, store, id, order._id);
  },
});

export const refresh = reportedAction("storePayments.refresh", {
  args: { orderId: v.id("storeOrders") },
  handler: async (ctx, { orderId }): Promise<void> => {
    const { order, store } = await forStaff(ctx, orderId);
    for (const checkout of order.checkouts ?? []) {
      if (!endedUnpaid(checkout.status) && !moneyReturned(checkout)) {
        await lookup(ctx, store, checkout.id, orderId);
      }
    }
  },
});

/** Only signed Order notifications can trigger a lookup with a store's token. */
export const webhook = reportedInternalAction("storePayments.webhook", {
  args: { storeId: v.string(), id: v.string(), signature: v.string(), requestId: v.string() },
  handler: async (ctx, { storeId, id, signature, requestId }): Promise<number> => {
    const store: Store | null = await ctx.runQuery(internal.storeServer.storeCredentials, {
      storeId,
    });
    if (!store) return 404;
    if (!store.mercadoPagoWebhookSecret || !store.mercadoPagoAccount?.id) return 503;
    const secret = readStoreSecret(
      storeSecret(),
      store.orgId,
      "webhook",
      store.mercadoPagoWebhookSecret,
    );
    if (
      !isCheckoutId(id) ||
      !isValidWebhookSignature({
        xSignature: signature,
        xRequestId: requestId,
        dataId: id,
        secret,
      })
    )
      return 401;
    try {
      await lookup(ctx, store, id);
    } catch (error) {
      // The dashboard sends sample IDs for testing. Retry other failures.
      if (!(error instanceof MercadoPagoError && error.status === 404)) throw error;
    }
    return 200;
  },
});

/** A 409 may mean the customer just paid. Confirm even after a lost response. */
async function cancel(ctx: ActionCtx, store: Store, orderId: Id<"storeOrders">, id: string) {
  try {
    await runMercadoPago(changeCheckout(accessToken(store), id, "cancel", `cancel-${id}`));
  } catch {
    // The fresh GET below decides whether the checkout really closed.
  }
  return lookup(ctx, store, id, orderId);
}

/** Do not record cash or a transfer until an open payment link is confirmed closed. */
export const close = reportedAction("storePayments.close", {
  args: {
    orderId: v.id("storeOrders"),
    method: v.union(v.literal("cash"), v.literal("transfer"), v.literal("cancel")),
  },
  handler: async (ctx, { orderId, method }): Promise<void> => {
    const { session, order, store } = await forStaff(ctx, orderId);
    if (session.role !== "admin")
      throw new ConvexError("Solo un administrador puede hacer esto.");
    if (!canPay(orderState(order))) throw new ConvexError(changed);
    const current = order.checkouts?.at(-1);
    if (current?.status === "created") {
      const result = await cancel(ctx, store, orderId, current.id);
      if (!endedUnpaid(result.checkout.status)) {
        throw new ConvexError(
          "El pago sigue abierto o ya se inició. Consultá el pedido en Mercado Pago.",
        );
      }
    }
    await ctx.runMutation(internal.storeServer.closeUnpaid, {
      orderId,
      method,
      orgId: session.orgId,
      userId: session.userId,
    });
  },
});

/** A scheduled backstop independent of the browser and webhook delivery. */
export const reconcile = reportedInternalAction("storePayments.reconcile", {
  args: {
    orderId: v.id("storeOrders"),
    checkoutId: v.string(),
    cancel: v.boolean(),
    attempt: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    const { orderId, checkoutId, attempt } = args;
    const loaded: Loaded | null = await ctx.runQuery(internal.storeServer.load, { orderId });
    if (!loaded) return;
    const { order, store } = loaded;
    const current = order.checkouts?.find((checkout) => checkout.id === checkoutId);
    if (current && (endedUnpaid(current.status) || moneyReturned(current))) return;
    const close = args.cancel || order.status !== "pending";
    try {
      const result =
        close && (!current || current.status === "created")
          ? await cancel(ctx, store, orderId, checkoutId)
          : await lookup(ctx, store, checkoutId, orderId);
      const status = result.checkout.status;
      if (
        status !== "processing" &&
        status !== "action_required" &&
        !(status === "created" && close)
      )
        return;
    } catch {
      // Short outages and a checkout not yet visible at Mercado Pago are retried.
    }
    const retry = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000, 6 * 60 * 60_000][attempt];
    if (retry === undefined) {
      await reportFailure("pos", "storePayments.reconcile");
      return;
    }
    await ctx.scheduler.runAfter(retry, internal.storePayments.reconcile, {
      ...args,
      attempt: attempt + 1,
    });
  },
});

/**
 * Recheck before every write. Retry uncertain writes with exactly the same
 * key. Once accepted, retry only reads. Neither a 2xx nor a timeout is
 * proof that money moved: the verified order drives the inventory return.
 */
export const sendRefund = reportedInternalAction("storePayments.sendRefund", {
  args: { orderId: v.id("storeOrders"), operationId: v.string(), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const { orderId, operationId } = args;
    const loaded: Loaded | null = await ctx.runQuery(internal.storeServer.load, { orderId });
    const request = loaded?.order.refundRequest;
    if (
      !loaded ||
      !request ||
      operationId !== request.operationId ||
      (request.state !== "queued" && request.state !== "submitted")
    )
      return;
    const { store } = loaded;
    const id = request.paymentId;
    let result: "retry" | "submitted" | "refused" | "read" = "read";
    try {
      const before = await lookup(ctx, store, id, orderId);
      if (
        before.outcome === "applied" &&
        !moneyReturned(before.checkout) &&
        request.state === "queued"
      ) {
        if (!refundable(before.checkout)) {
          result = "refused";
        } else {
          try {
            await runMercadoPago(
              changeCheckout(accessToken(store), id, "refund", `refund-${id}-${operationId}`),
            );
            result = "submitted";
          } catch (error) {
            result =
              error instanceof MercadoPagoError && !error.retryable ? "refused" : "retry";
          }
          await lookup(ctx, store, id, orderId);
        }
      }
    } catch {
      // Leave the request attached. The webhook can still confirm a refund.
    }
    await ctx.runMutation(internal.storeServer.recordRefundAttempt, { ...args, result });
  },
});
