import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { promotionsForOrg } from "./promotions";
import { isListed, paymentsReady, storeByAddress, storefrontProduct } from "./store";
import { query, type QueryCtx } from "./_generated/server";
import { MAX_ORDER_LINES, STORE_ORDER_TTL_MS } from "../src/lib/store";
import { canPay, orderState } from "../src/lib/store-payments";

/*
 * What a buyer sees of a store. Every function here is public and needs no
 * session: buyers have no accounts. They only ever return what the
 * storefront shows (no barcodes, no ledger, no other business's rows) and
 * nothing at all for a store that is closed.
 */

/**
 * The store an address or domain names (see storeByAddress) when it is
 * open to buyers; null otherwise. Every function below takes either as
 * `slug`.
 */
async function openStore(ctx: QueryCtx, slug: string) {
  const store = await storeByAddress(ctx, slug);
  return store?.enabled && paymentsReady(store) ? store : null;
}

/** The storefront's header: its name and whether it can take orders. */
export const store = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const store = await openStore(ctx, args.slug);
    if (!store) return null;
    return {
      name: store.name,
      slug: store.slug,
      domain: store.domain,
      checkoutNote: store.checkoutNote,
      acceptsOrders: paymentsReady(store),
    };
  },
});

/**
 * The products the store lists, newest first, one page at a time. A closed
 * or unknown store lists nothing.
 */
export const products = query({
  args: { slug: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const store = await openStore(ctx, args.slug);
    if (!store) return { page: [], isDone: true, continueCursor: "" };
    const listed =
      store.catalog === "published"
        ? ctx.db
            .query("products")
            .withIndex("by_org_store", (q) =>
              q.eq("orgId", store.orgId).eq("storePublished", true).eq("deletedAt", undefined),
            )
        : ctx.db
            .query("products")
            .withIndex("by_org", (q) => q.eq("orgId", store.orgId))
            .filter((q) => q.eq(q.field("deletedAt"), undefined));
    const [page, promotions] = await Promise.all([
      listed
        .order("desc")
        .filter((q) => q.gt(q.field("unitPriceCents"), 0))
        .paginate(args.paginationOpts),
      promotionsForOrg(ctx, store.orgId),
    ]);
    return {
      ...page,
      page: page.page.map((product) => storefrontProduct(product, promotions)),
    };
  },
});

/** Most results a storefront search returns. */
const SEARCH_LIMIT = 48;

/**
 * Searches the store's products by name (the last word may be a prefix,
 * as in the catalog page's search).
 */
export const search = query({
  args: { slug: v.string(), term: v.string() },
  handler: async (ctx, args) => {
    const store = await openStore(ctx, args.slug);
    const term = args.term.trim().slice(0, 100);
    if (!store || term === "") return [];
    const [found, promotions] = await Promise.all([
      ctx.db
        .query("products")
        .withSearchIndex("search_name", (q) => q.search("name", term).eq("orgId", store.orgId))
        .filter((q) =>
          q.and(
            q.eq(q.field("deletedAt"), undefined),
            q.gt(q.field("unitPriceCents"), 0),
            store.catalog === "published" ? q.eq(q.field("storePublished"), true) : true,
          ),
        )
        .take(SEARCH_LIMIT),
      promotionsForOrg(ctx, store.orgId),
    ]);
    return found.map((product) => storefrontProduct(product, promotions));
  },
});

/** One product's page: the card's data plus its description. */
export const product = query({
  args: { slug: v.string(), productId: v.string() },
  handler: async (ctx, args) => {
    const store = await openStore(ctx, args.slug);
    const id = ctx.db.normalizeId("products", args.productId);
    if (!store || !id) return null;
    const product = await ctx.db.get(id);
    if (!product || !isListed(store, product)) return null;
    const promotions = await promotionsForOrg(ctx, store.orgId);
    return {
      ...storefrontProduct(product, promotions),
      description: product.description,
    };
  },
});

/**
 * The cart's products as the store sells them now. Ids that are unknown,
 * no longer listed or another store's are absent, which the cart page
 * shows as "no longer available".
 */
export const cart = query({
  args: { slug: v.string(), productIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const store = await openStore(ctx, args.slug);
    if (!store) return [];
    const ids = [...new Set(args.productIds)].slice(0, MAX_ORDER_LINES);
    const [rows, promotions] = await Promise.all([
      Promise.all(
        ids.map(async (raw) => {
          const id = ctx.db.normalizeId("products", raw);
          return id ? await ctx.db.get(id) : null;
        }),
      ),
      promotionsForOrg(ctx, store.orgId),
    ]);
    return rows
      .filter((product) => product !== null && isListed(store, product))
      .map((product) => storefrontProduct(product!, promotions));
  },
});

/** Recover an order even if the reservation changed the cart before the
 * create response arrived. The same private token is needed to view it. */
export const resume = query({
  args: { slug: v.string(), token: v.string() },
  handler: async (ctx, { slug, token }) => {
    if (!/^[a-f0-9]{64}$/.test(token)) return null;
    const store = await openStore(ctx, slug);
    if (!store) return null;
    const order = await ctx.db
      .query("storeOrders")
      .withIndex("by_store_token", (q) => q.eq("storeId", store._id).eq("accessToken", token))
      .unique();
    if (!order) return null;
    const state = orderState(order);
    return { orderId: order._id, state };
  },
});

/** Compares two secrets without stopping at the first different character. */
export function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

/**
 * An order as its buyer follows it, live: what they bought, whether it is
 * paid and whether a payment can be opened. Only with the order's secret
 * (the token in the buyer's link); null for anything else.
 */
export const order = query({
  args: { orderId: v.string(), token: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("storeOrders", args.orderId);
    if (!id) return null;
    const order = await ctx.db.get(id);
    if (!order || !sameSecret(order.accessToken, args.token)) return null;
    const store = await ctx.db.get(order.storeId);
    const state = orderState(order);
    const expiresAt = order.createdAt + STORE_ORDER_TTL_MS;
    return {
      _id: order._id,
      createdAt: order.createdAt,
      state,
      expiresAt,
      pickedUp: order.pickedUpAt !== undefined,
      canPay:
        !!order.checkouts &&
        canPay(state) &&
        Date.now() < expiresAt &&
        !!store?.enabled &&
        paymentsReady(store),
      hasCheckout:
        !!order.checkouts?.length && order.collectorId === store?.mercadoPagoAccount?.id,
      buyerName: order.buyer.name,
      items: order.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        totalCents: item.totalCents ?? item.unitPriceCents * item.quantity,
      })),
      totalCents: order.totalCents,
      store: store && {
        name: store.name,
        slug: store.slug,
        checkoutNote: store.checkoutNote,
      },
    };
  },
});
