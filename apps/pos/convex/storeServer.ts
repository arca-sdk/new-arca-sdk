import { MAX_AMOUNT_CENTS } from "@arca-sdk/core/format";
import { ConvexError, v } from "convex/values";
import { applyRollups } from "./analytics";
import { consumeStock, withUnitCosts } from "./invoices";
import { promotionsForOrg } from "./promotions";
import { insertSaleReturn, returnableSale } from "./returns";
import { isListed, paymentsReady, storeByAddress } from "./store";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { storeCheckoutValidator, storeOrderInput } from "./schema";
import { withPromotion } from "../src/lib/promotions";
import { isPosHost, normalizeStoreDomain } from "../src/lib/storefront-host";
import {
  availableUnits,
  buyerProblem,
  centsLeftToReturn,
  linesLeftToReturn,
  MAX_LINE_QUANTITY,
  MAX_ORDER_LINES,
  normalizeBuyer,
  orderPageUrl,
  STORE_ORDER_TTL_MS,
  STORE_UTC_OFFSET_MINUTES,
  storeCartTotals,
} from "../src/lib/store";
import {
  canPay,
  endedUnpaid,
  paymentFlags,
  moneyReturned,
  newerCheckout,
  orderState,
  paysOrder,
  type StoreCheckout,
} from "../src/lib/store-payments";

type Order = Doc<"storeOrders">;

/** Orders one client (an IP) may place in one store per window. */
const ORDER_RATE_LIMIT = 10;
const ORDER_RATE_WINDOW_MS = 10 * 60 * 1000;

/**
 * Counts one more use of `key` in its fixed window, refusing past `limit`.
 * The count rolls back with the mutation, so only orders actually placed
 * count against the client.
 */
async function hitRateLimit(ctx: MutationCtx, key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const row = await ctx.db
    .query("storeRateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  if (!row) {
    await ctx.db.insert("storeRateLimits", { key, windowStart: now, count: 1 });
    return;
  }
  if (now - row.windowStart >= windowMs) {
    await ctx.db.patch(row._id, { windowStart: now, count: 1 });
    return;
  }
  if (row.count >= limit) {
    throw new ConvexError(
      "Hiciste muchos pedidos seguidos. Esperá unos minutos y volvé a intentar.",
    );
  }
  await ctx.db.patch(row._id, { count: row.count + 1 });
}

/**
 * Price the cart and reserve the tracked units atomically. Retries find
 * their own order before checking the stock they already reserved.
 */
export const createOrder = internalMutation({
  args: storeOrderInput,
  handler: async (ctx, args) => {
    const store = await storeByAddress(ctx, args.slug);
    if (!store || !store.enabled) {
      throw new ConvexError("La tienda no está disponible.");
    }
    if (!paymentsReady(store) || !store.mercadoPagoAccount?.id) {
      throw new ConvexError("La tienda todavía no acepta pagos.");
    }
    const origin = new URL(args.origin);
    if (
      origin.origin !== args.origin ||
      (!isPosHost(origin.hostname) && normalizeStoreDomain(origin.hostname) !== store.domain)
    ) {
      throw new ConvexError("La dirección no corresponde a esta tienda.");
    }
    const replay = await ctx.db
      .query("storeOrders")
      .withIndex("by_store_token", (q) =>
        q.eq("storeId", store._id).eq("accessToken", args.token),
      )
      .unique();
    if (replay) return { orderId: replay._id, token: replay.accessToken };

    if (!/^[a-f0-9]{64}$/.test(args.token)) throw new Error("Token de pedido inválido.");
    const buyer = normalizeBuyer(args.buyer);
    const problem = buyerProblem(buyer);
    if (problem) throw new ConvexError(problem);

    const quantities = new Map<string, number>();
    for (const item of args.items) {
      if (
        !Number.isInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > MAX_LINE_QUANTITY
      ) {
        throw new ConvexError("Las cantidades deben ser enteras, de 1 a 999.");
      }
      const quantity = (quantities.get(item.productId) ?? 0) + item.quantity;
      if (quantity > MAX_LINE_QUANTITY) {
        throw new ConvexError("Un artículo admite hasta 999 unidades.");
      }
      quantities.set(item.productId, quantity);
    }
    if (quantities.size === 0) throw new ConvexError("El carrito está vacío.");
    if (quantities.size > MAX_ORDER_LINES) {
      throw new ConvexError(`Un pedido lleva hasta ${MAX_ORDER_LINES} productos distintos.`);
    }

    await hitRateLimit(
      ctx,
      `order:${store._id}:${args.clientKey}`,
      ORDER_RATE_LIMIT,
      ORDER_RATE_WINDOW_MS,
    );

    const promotions = await promotionsForOrg(ctx, store.orgId);
    const lines = [];
    const reservations = [];
    for (const [productId, quantity] of quantities) {
      const id = ctx.db.normalizeId("products", productId);
      const product = id ? await ctx.db.get(id) : null;
      if (!product || !isListed(store, product)) {
        throw new ConvexError(
          "Un producto del carrito ya no está a la venta. Revisá el carrito.",
        );
      }
      const available = availableUnits(product.stockQuantity, product.storeReserved);
      if (available !== null && quantity > available) {
        throw new ConvexError(
          available === 0
            ? `«${product.name}» se agotó. Sacalo del carrito para seguir.`
            : `De «${product.name}» quedan ${available} unidades.`,
        );
      }
      if (available !== null) {
        await ctx.db.patch(product._id, {
          storeReserved: (product.storeReserved ?? 0) + quantity,
        });
        reservations.push({ productId: product._id, quantity });
      }
      const priced = withPromotion(product, promotions);
      lines.push({
        product: {
          barcode: product.barcode,
          name: product.name,
          unitPriceCents: product.unitPriceCents,
          ivaRateId: product.ivaRateId,
          discount: priced.discount,
          promotionId: priced.promotionId,
          globalDiscountApplies: priced.globalDiscountApplies,
          promotionGlobalDiscountApplies: priced.promotionGlobalDiscountApplies,
        },
        quantity,
      });
    }
    const totals = storeCartTotals(lines);
    if (totals.totalCents <= 0 || totals.totalCents > MAX_AMOUNT_CENTS) {
      throw new ConvexError("El total del pedido no es válido.");
    }

    if (totals.totalCents !== args.quotedTotalCents) {
      throw new ConvexError("Cambió el total. Revisá el carrito antes de pagar.");
    }
    const createdAt = Date.now();
    const orderId = await ctx.db.insert("storeOrders", {
      orgId: store.orgId,
      storeId: store._id,
      createdAt,
      origin: args.origin,
      collectorId: store.mercadoPagoAccount.id,
      accountInUse: true,
      reservations,
      checkouts: [],
      status: "pending",
      accessToken: args.token,
      buyer,
      items: lines.map((line, index) => ({
        ...line.product,
        quantity: line.quantity,
        totalCents: totals.lineTotalsCents[index]!,
      })),
      totalCents: totals.totalCents,
    });
    await ctx.scheduler.runAt(createdAt + STORE_ORDER_TTL_MS, internal.storeServer.expire, {
      orderId,
    });
    return { orderId, token: args.token };
  },
});

/** Only actions in this deployment can read credentials and buyer tokens. */
export const load = internalQuery({
  args: { orderId: v.string() },
  handler: async (ctx, { orderId }) => {
    const id = ctx.db.normalizeId("storeOrders", orderId);
    const order = id ? await ctx.db.get(id) : null;
    if (!order?.checkouts) return null;
    const store = await ctx.db.get(order.storeId);
    return store && order.collectorId === store.mercadoPagoAccount?.id
      ? { order, store }
      : null;
  },
});

export const storeCredentials = internalQuery({
  args: { storeId: v.string() },
  handler: async (ctx, { storeId }) => {
    const id = ctx.db.normalizeId("stores", storeId);
    return id ? await ctx.db.get(id) : null;
  },
});

/** Only an unexpired order that has no money in flight can open a checkout. */
function payable(order: Order) {
  return (
    order.status === "pending" &&
    canPay(orderState(order)) &&
    order.createdAt + STORE_ORDER_TTL_MS > Date.now()
  );
}

/** Accept only the latest checkout, with the amount the buyer agreed to. */
function reusableUrl(order: Order, checkedId: string | undefined) {
  const last = order.checkouts?.at(-1);
  if (!last || last.status !== "created" || last.id !== checkedId) return null;
  if (last.currency !== "ARS" || last.amountCents !== order.totalCents) {
    throw new ConvexError("El importe no coincide con el pedido. Comunicate con la tienda.");
  }
  return order.checkoutUrl ?? null;
}

/**
 * Re-read after the provider lookup, so an approval, cancellation, or
 * another tab attaching a new checkout while we waited wins. Requests
 * racing to create the same checkout share both the key and the payload.
 */
export const beginCheckout = internalMutation({
  args: { orderId: v.id("storeOrders"), key: v.string(), checkedId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order?.checkouts || !order.origin || !payable(order)) return null;
    const store = await ctx.db.get(order.storeId);
    if (
      !store?.enabled ||
      !paymentsReady(store) ||
      order.collectorId !== store.mercadoPagoAccount?.id
    ) {
      return null;
    }
    if (!(await fulfillableTicket(ctx, order))) {
      throw new ConvexError(
        "Ya no hay stock para este pedido. Antes de pagar, comunicate con la tienda.",
      );
    }
    if (order.checkouts.at(-1)?.status === "created") {
      const url = reusableUrl(order, args.checkedId);
      return url ? { kind: "reuse" as const, url } : null;
    }
    if (order.checkouts.length >= 20) {
      throw new ConvexError("Se agotaron los intentos de pago. Comunicate con la tienda.");
    }
    const opening = order.opening ?? {
      key: args.key,
      startedAt: Date.now(),
      storeName: store.name,
      returnUrl: orderPageUrl(order.origin, store.slug, order._id, order.accessToken),
    };
    if (!order.opening) await ctx.db.patch(order._id, { opening });
    return { kind: "create" as const, opening };
  },
});

export const attachCheckout = internalMutation({
  args: {
    orderId: v.id("storeOrders"),
    key: v.string(),
    checkoutId: v.string(),
    url: v.string(),
  },
  handler: async (ctx, { orderId, key, checkoutId, url }) => {
    const order = await ctx.db.get(orderId);
    if (!order?.checkouts) return null;
    const store = await ctx.db.get(order.storeId);
    // Racing POSTs share one provider key. Never revive a superseded or paid link.
    if (order.checkouts.some((entry) => entry.id === checkoutId)) {
      return store?.enabled && payable(order) ? reusableUrl(order, checkoutId) : null;
    }
    const current = order.opening?.key === key;
    const usable = current && store?.enabled && payable(order);
    if (current) {
      const created = {
        id: checkoutId,
        status: "created",
        currency: "ARS",
        amountCents: order.totalCents,
        updatedAt: 0,
      };
      await ctx.db.patch(orderId, {
        checkouts: [...order.checkouts, created],
        opening: undefined,
        checkoutUrl: usable ? url : undefined,
      });
    }
    await ctx.scheduler.runAfter(usable ? 60_000 : 0, internal.storePayments.reconcile, {
      orderId,
      checkoutId,
      cancel: !usable,
      attempt: 0,
    });
    return usable ? url : null;
  },
});

function closedWithoutSale(checkout: StoreCheckout) {
  return endedUnpaid(checkout.status) || moneyReturned(checkout);
}

/** Stock movements describe physical sales and returns, never reservations. */
async function release(ctx: MutationCtx, order: Order) {
  for (const { productId, quantity } of order.reservations ?? []) {
    const product = await ctx.db.get(productId);
    if (!product || product.orgId !== order.orgId) continue;
    const left = (product.storeReserved ?? 0) - quantity;
    await ctx.db.patch(productId, { storeReserved: left > 0 ? left : undefined });
  }
  await ctx.db.patch(order._id, { reservations: undefined });
}

/**
 * A register sale may have used physical stock, or this payment may be late
 * and the last unit now belongs to another reservation. Never turn that
 * charge into an unfulfillable sale. Keep it visible for the store to refund.
 */
async function fulfillableTicket(ctx: MutationCtx, order: Order) {
  const costed = await withUnitCosts(ctx, order.orgId, order.items);
  const held = new Map(order.reservations?.map((row) => [row.productId, row.quantity]));
  for (const item of order.items) {
    const product = costed.products.get(item.barcode);
    if (!product) return null;
    const others = Math.max(0, (product.storeReserved ?? 0) - (held.get(product._id) ?? 0));
    const available = availableUnits(product.stockQuantity, others);
    if (available !== null && available < item.quantity) return null;
  }
  return costed;
}

async function settle(
  ctx: MutationCtx,
  order: Order,
  method: "other" | "cash" | "transfer",
  checkoutId?: string,
  userId?: string,
) {
  const costed = await fulfillableTicket(ctx, order);
  if (!costed) return false;
  const paidAt = Date.now();
  const { items } = costed;
  const saleId = await ctx.db.insert("sales", {
    orgId: order.orgId,
    createdAt: paidAt,
    createdBy: userId,
    totalCents: order.totalCents,
    paymentMethod: method,
    items,
    operationId: `store-order:${order._id}`,
    storeOrderId: order._id,
    rolledUpAt: paidAt,
  });
  await release(ctx, order);
  await consumeStock(ctx, order.orgId, costed, { saleId }, paidAt);
  await applyRollups(ctx, order.orgId, {
    createdAt: paidAt,
    utcOffsetMinutes: STORE_UTC_OFFSET_MINUTES,
    items,
    totalCents: order.totalCents,
    invoiced: false,
    paymentMethod: method,
  });
  await ctx.db.patch(order._id, {
    status: "paid",
    accountInUse: undefined,
    paidCheckoutId: checkoutId,
    offlinePayment: method === "other" ? undefined : method,
    handledBy: userId,
    paidAt,
    saleId,
    checkoutUrl: undefined,
  });
  return true;
}

/**
 * Once the payment that paid an order went back to the buyer, records a
 * devolución of everything its sale has left to give back, dated now: the
 * money leaves the reports and, when an admin asked for this refund with
 * the units back to stock (see store.requestRefund), the units return. A
 * refund made from Mercado Pago itself, or a chargeback, leaves the stock
 * alone: nobody said the goods came back. A sale with a factura, or still
 * waiting on one, is left to the business (a nota de crédito only ARCA can
 * authorize); the store page says what is missing (see store.orderRow).
 * So is one with only units charged nothing left (the free ones of a
 * promotion, after the rest was returned at the register): a devolución
 * needs an amount, and the refund has to be recorded all the same.
 */
async function giveBackOrder(
  ctx: MutationCtx,
  order: Doc<"storeOrders">,
  payment: { id: string; status: string },
) {
  const now = Date.now();
  const request =
    payment.status === "refunded" &&
    order.refundRequest?.state !== "failed" &&
    order.refundRequest?.paymentId === payment.id
      ? order.refundRequest
      : undefined;
  let returnSaleId: Id<"sales"> | undefined;
  const ticket = order.saleId ? await returnableSale(ctx, order.orgId, order.saleId) : null;
  if (ticket) {
    const lines = linesLeftToReturn(ticket.items, ticket.returned);
    if (centsLeftToReturn(ticket.items, ticket.returned) > 0) {
      returnSaleId = await insertSaleReturn(ctx, ticket, {
        lines,
        restock: request?.restock ?? false,
        paymentMethod: "other",
        createdAt: now,
        utcOffsetMinutes: STORE_UTC_OFFSET_MINUTES,
        operationId: `store-refund:${order._id}`,
        createdBy: request?.requestedBy,
      });
    }
  }
  await ctx.db.patch(order._id, {
    refundedAt: now,
    returnSaleId,
  });
}

/**
 * The only payment writer. Both lookup paths must supply a checkout we
 * actually issued, in this store, with the exact external reference. The
 * order, sale, reports and inventory change in a single Convex transaction.
 */
export const recordCheckout = internalMutation({
  args: {
    storeId: v.id("stores"),
    collectorId: v.string(),
    reference: v.string(),
    expectedOrderId: v.optional(v.id("storeOrders")),
    checkout: storeCheckoutValidator,
  },
  handler: async (ctx, { storeId, collectorId, reference, expectedOrderId, checkout }) => {
    const id = ctx.db.normalizeId("storeOrders", reference);
    if (!id || (expectedOrderId && id !== expectedOrderId)) return "ignored";
    const order = await ctx.db.get(id);
    if (!order?.checkouts || order.storeId !== storeId || order.collectorId !== collectorId)
      return "ignored";
    const previous = order.checkouts.find((entry) => entry.id === checkout.id);
    if (!previous) return order.opening ? "retry" : "ignored";
    if (!newerCheckout(previous, checkout)) return "stale";

    const checkouts = order.checkouts.map((entry) =>
      entry.id === checkout.id ? checkout : entry,
    );
    const returned = moneyReturned(checkout);
    const refundRequest =
      returned && order.refundRequest?.paymentId === checkout.id
        ? undefined
        : order.refundRequest;
    // Once an approval is set aside, it stays there. A later read of the
    // same charge must not sell an order the staff are already refunding.
    const canSettle =
      !order.saleId &&
      order.status !== "cancelled" &&
      previous.status !== "processed" &&
      paysOrder(checkout, order.totalCents);
    const paid = canSettle && (await settle(ctx, order, "other", checkout.id));
    if (returned && order.paidCheckoutId === checkout.id && order.refundedAt === undefined) {
      await giveBackOrder(ctx, order, checkout);
    }
    const current = {
      ...order,
      checkouts,
      status: paid ? ("paid" as const) : order.status,
      paidCheckoutId: paid ? checkout.id : order.paidCheckoutId,
      refundRequest,
    };
    const latest = checkouts.at(-1);
    const stop = paid || !canPay(orderState(current));
    // Approval of a previous attempt can race the opening of a replacement.
    if (
      stop &&
      latest?.status === "created" &&
      latest.id !== checkout.id &&
      order.checkoutUrl
    ) {
      await ctx.scheduler.runAfter(0, internal.storePayments.reconcile, {
        orderId: order._id,
        checkoutId: latest.id,
        cancel: true,
        attempt: 0,
      });
    }
    if (
      !paid &&
      !order.saleId &&
      order.reservations &&
      (order.status === "expired" || checkouts.some(moneyReturned)) &&
      checkouts.every(closedWithoutSale)
    ) {
      await release(ctx, order);
    }
    await ctx.db.patch(order._id, {
      checkouts,
      refundRequest,
      ...paymentFlags(current),
      ...(stop || latest?.status !== "created" ? { checkoutUrl: undefined } : {}),
    });
    return "applied";
  },
});

/** A payment started while the staff were cancelling the checkout wins. */
export const closeUnpaid = internalMutation({
  args: {
    orderId: v.id("storeOrders"),
    orgId: v.string(),
    userId: v.string(),
    method: v.union(v.literal("cancel"), v.literal("cash"), v.literal("transfer")),
  },
  handler: async (ctx, { orderId, orgId, userId, method }) => {
    const order = await ctx.db.get(orderId);
    if (
      !order?.checkouts ||
      order.orgId !== orgId ||
      !payable(order) ||
      order.checkouts.some((checkout) => !endedUnpaid(checkout.status))
    ) {
      throw new ConvexError(
        "El pedido cambió o hay un pago en curso. Revisá el estado del cobro.",
      );
    }
    if (method !== "cancel") {
      if (!(await settle(ctx, order, method, undefined, userId))) {
        throw new ConvexError("Falta stock para entregar este pedido.");
      }
    } else {
      await release(ctx, order);
      await ctx.db.patch(orderId, {
        status: "cancelled",
        handledBy: userId,
        checkoutUrl: undefined,
        accountInUse: undefined,
      });
    }
  },
});

/** Finish only the request we actually sent. A webhook may have finished first. */
export const recordRefundAttempt = internalMutation({
  args: {
    orderId: v.id("storeOrders"),
    operationId: v.string(),
    attempt: v.number(),
    result: v.union(
      v.literal("refused"),
      v.literal("submitted"),
      v.literal("retry"),
      v.literal("read"),
    ),
  },
  handler: async (ctx, { orderId, operationId, attempt, result }) => {
    const order = await ctx.db.get(orderId);
    const request = order?.refundRequest;
    if (!order || !request || request.operationId !== operationId || request.state === "failed")
      return;
    const delay = [30_000, 5 * 60_000, 30 * 60_000][attempt];
    const submitted = !!request.submitted || result === "submitted";
    const state =
      result === "refused" && !submitted
        ? ("failed" as const)
        : delay === undefined
          ? ("uncertain" as const)
          : submitted
            ? ("submitted" as const)
            : ("queued" as const);
    const refundRequest = {
      ...request,
      state,
      submitted: submitted ? (true as const) : undefined,
    };
    await ctx.db.patch(orderId, {
      refundRequest,
      ...paymentFlags({ ...order, refundRequest }),
    });
    if (delay !== undefined && state !== "failed") {
      await ctx.scheduler.runAfter(delay, internal.storePayments.sendRefund, {
        orderId,
        operationId,
        attempt: attempt + 1,
      });
    }
  },
});

/**
 * Normally the last attempt has already finished by now. If a scheduled
 * action stopped unexpectedly, expose the original request for recovery.
 */
export const checkRefund = internalMutation({
  args: { orderId: v.id("storeOrders"), operationId: v.string(), requestedAt: v.number() },
  handler: async (ctx, { orderId, operationId, requestedAt }) => {
    const order = await ctx.db.get(orderId);
    const request = order?.refundRequest;
    if (
      !order ||
      !request ||
      request.operationId !== operationId ||
      request.requestedAt !== requestedAt ||
      (request.state !== "queued" && request.state !== "submitted")
    )
      return;
    await ctx.db.patch(orderId, {
      refundRequest: { ...request, state: "uncertain" },
      paymentToReview: true,
    });
  },
});

async function expireOne(ctx: MutationCtx, order: Order) {
  if (order.status !== "pending" || order.createdAt + STORE_ORDER_TTL_MS > Date.now()) return;
  // Stop new checkouts at the deadline. Keep the units until Mercado Pago
  // confirms closure, since an on-time payment may still be in flight.
  if (order.reservations && order.checkouts?.every(closedWithoutSale)) {
    await release(ctx, order);
  }
  await ctx.db.patch(order._id, {
    status: "expired",
    checkoutUrl: undefined,
    ...paymentFlags({ ...order, status: "expired" }),
  });
  const last = order.checkouts?.at(-1);
  if (last && !closedWithoutSale(last)) {
    await ctx.scheduler.runAfter(0, internal.storePayments.reconcile, {
      orderId: order._id,
      checkoutId: last.id,
      cancel: last.status === "created",
      attempt: 0,
    });
  }
}

export const expire = internalMutation({
  args: { orderId: v.id("storeOrders") },
  handler: async (ctx, { orderId }) => {
    const order = await ctx.db.get(orderId);
    if (order) await expireOne(ctx, order);
  },
});

/** Hourly backstop for interrupted jobs. Each order may hold 50 products. */
const SWEEP_BATCH = 20;
const LIMIT_BATCH = 200;
export const expireOrders = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const stale = await ctx.db
      .query("storeOrders")
      .withIndex("by_status_createdAt", (q) =>
        q.eq("status", "pending").lte("createdAt", now - STORE_ORDER_TTL_MS),
      )
      .take(SWEEP_BATCH);
    for (const order of stale) await expireOne(ctx, order);
    const limits = await ctx.db
      .query("storeRateLimits")
      .withIndex("by_windowStart", (q) => q.lt("windowStart", now - 24 * 60 * 60_000))
      .take(LIMIT_BATCH);
    for (const row of limits) await ctx.db.delete(row._id);
    if (stale.length === SWEEP_BATCH || limits.length === LIMIT_BATCH) {
      await ctx.scheduler.runAfter(0, internal.storeServer.expireOrders, {});
    }
  },
});
