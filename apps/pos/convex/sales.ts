import { v } from "convex/values";
import { isValidDiscountPercent, VOUCHER_TYPE_BY_CLASS } from "@arca-sdk/core/invoice";
import { applyRollups, assertValidUtcOffset } from "./analytics";
import { requireOrg, requireOrgId } from "./auth";
import { requireSubscription } from "./billing";
import { configForOrg } from "./config";
import {
  claimForOrg,
  consumeStock,
  HISTORY_DAY_LIMIT,
  invoiceableSale,
  operationByKey,
  RECENT_LIMIT,
  withUnitCosts,
} from "./invoices";
import { cartPricingForOrg } from "./products";
import { mutation, query, type QueryCtx } from "./_generated/server";
import {
  invoiceItemValidator,
  paymentMethodValidator,
  pendingInvoiceValidator,
} from "./schema";
import type { Doc } from "./_generated/dataModel";

/** The sale (or devolución) recorded under one idempotency key, if any. */
function saleByOperationId(ctx: QueryCtx, orgId: string, operationId: string) {
  return ctx.db
    .query("sales")
    .withIndex("by_org_operation", (q) =>
      q.eq("orgId", orgId).eq("operationId", operationId),
    )
    .first();
}

/**
 * Claim the invoice and read its inputs in one transaction. A recorded or
 * in-flight invoice needs no inputs. A cart already saved as a ticket must
 * keep its original lines even if a product has since changed or disappeared.
 * As in getCredentials, only the server can decrypt the issuer's PEMs.
 */
export const claimCart = mutation({
  args: { operationId: v.string(), codes: v.array(v.string()) },
  handler: async (ctx, { operationId, codes }) => {
    const orgId = await requireOrgId(ctx);
    const claim = await claimForOrg(ctx, orgId, operationId);
    if (claim.state !== "claimed") return claim;

    const [saved, credentials] = await Promise.all([
      saleByOperationId(ctx, orgId, operationId),
      configForOrg(ctx, orgId),
    ]);
    const cart = saved
      ? { kind: "saved" as const, sale: await invoiceableSale(ctx, orgId, saved) }
      : { kind: "new" as const, pricing: await cartPricingForOrg(ctx, orgId, codes) };
    return { ...claim, checkout: { credentials, cart } };
  },
});

/** The sale a devolución gives back, as its title line and printed ticket need it. */
export interface ReturnedRef {
  createdAt: number;
}

/**
 * Attaches to every devolución the sale it gives back (one read per return
 * row, rare on any list; sale rows are never edited).
 */
async function withReturned(
  ctx: QueryCtx,
  rows: Doc<"sales">[],
): Promise<(Doc<"sales"> & { returned?: ReturnedRef })[]> {
  return await Promise.all(
    rows.map(async (row) => {
      if (row.returnedSaleId === undefined) return row;
      const original = await ctx.db.get(row.returnedSaleId);
      return original ? { ...row, returned: { createdAt: original.createdAt } } : row;
    }),
  );
}

/**
 * Persists a sale that was not invoiced through ARCA and consumes its stock.
 * Idempotent on `operationId`: a replay returns the sale already recorded
 * for that key without touching stock again. Convex indexes are not unique
 * constraints, so the check lives here, inside the transaction.
 *
 * The amounts are re-checked even though the TanStack server function
 * already validated them: this mutation is public, so a client holding the
 * user's token can call it directly.
 */
export const recordSale = mutation({
  args: {
    createdAt: v.number(),
    /** Final amount in integer ARS cents. */
    totalCents: v.number(),
    globalDiscountPercent: v.optional(v.number()),
    paymentMethod: v.optional(paymentMethodValidator),
    items: v.array(invoiceItemValidator),
    operationId: v.string(),
    /** The factura whose emission ended without ARCA's answer (see the schema). */
    pendingInvoice: v.optional(pendingInvoiceValidator),
    /** The register's timezone offset, which decides the rollup day (see localUtcOffsetMinutes). */
    utcOffsetMinutes: v.number(),
  },
  handler: async (ctx, args) => {
    const { orgId, userId } = await requireOrg(ctx);
    assertValidUtcOffset(args.utcOffsetMinutes);
    const existing = await saleByOperationId(ctx, orgId, args.operationId);
    if (existing) return existing;

    // ARCA may have received the request just before the plan expired.
    // Only a matching, already attempted invoice can finish as a pending ticket.
    const pending = args.pendingInvoice;
    const claim = pending?.operationId === args.operationId
      ? await operationByKey(ctx, orgId, args.operationId)
      : null;
    if (
      !pending ||
      claim?.status !== "pending" ||
      claim.attempt?.voucherType !== VOUCHER_TYPE_BY_CLASS[pending.invoiceClass]
    ) {
      await requireSubscription(ctx, orgId);
    }

    if (!Number.isInteger(args.totalCents) || args.totalCents <= 0) {
      throw new Error("El total debe ser un entero positivo en centavos.");
    }
    if (
      args.globalDiscountPercent !== undefined &&
      !isValidDiscountPercent(args.globalDiscountPercent)
    ) {
      throw new Error("El descuento global debe ser un entero entre 1 y 99.");
    }
    if (args.items.length === 0) {
      throw new Error("La venta no tiene productos.");
    }

    const costed = await withUnitCosts(ctx, orgId, args.items);
    const { items } = costed;
    const { utcOffsetMinutes, ...row } = { ...args, items };
    const saleId = await ctx.db.insert("sales", {
      orgId,
      createdBy: userId,
      ...row,
      rolledUpAt: Date.now(),
    });
    await consumeStock(ctx, orgId, costed, { saleId }, args.createdAt);
    await applyRollups(ctx, orgId, {
      createdAt: args.createdAt,
      utcOffsetMinutes,
      items,
      totalCents: args.totalCents,
      invoiced: false,
      paymentMethod: args.paymentMethod,
    });
    return (await ctx.db.get(saleId))!;
  },
});

/**
 * The sale recorded under one operation id, if any. createInvoice asks
 * before emitting: a cart whose factura was left pending was saved as a
 * sale under the cart's key, and a replay must invoice that sale rather
 * than record the cart a second time.
 */
export const getSaleByOperation = query({
  args: { operationId: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await saleByOperationId(ctx, orgId, args.operationId);
  },
});

/** A sale as the factura issued for it afterwards needs it; null when it admits none (see invoiceableSale). */
export const getInvoiceable = query({
  args: { saleId: v.id("sales") },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    return await invoiceableSale(ctx, orgId, args.saleId);
  },
});

/**
 * Marks a sale as waiting on the factura about to be asked of ARCA, when the
 * sale was there first (the cashier is invoicing it from the list). It runs
 * before the request, so a ticket whose factura ARCA may hold is never
 * without the flag that keeps it from being returned. The flag also says
 * which operation claim is invoicing the ticket: a pending one is never
 * replaced (that would forget the claim that knows which voucher to look
 * up), and a caller holding a different claim is refused.
 */
export const markPendingInvoice = mutation({
  args: { saleId: v.id("sales"), pendingInvoice: pendingInvoiceValidator },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const sale = await invoiceableSale(ctx, orgId, args.saleId);
    if (!sale) throw new Error("Esa venta no admite una factura.");
    const pending = sale.pendingInvoice;
    if (!pending) {
      await ctx.db.patch(sale._id, { pendingInvoice: args.pendingInvoice });
    } else if (pending.operationId !== args.pendingInvoice.operationId) {
      // Another request is invoicing this ticket under its own claim (it
      // flagged the ticket after this one read it). The two claims do not
      // see each other, so this one must stop here, before ARCA is asked,
      // or the ticket could end up with two facturas.
      throw new Error(
        "Ya hay una factura en curso para este ticket. Esperá a que termine y volvé a intentar.",
      );
    }
  },
});

/**
 * Takes back a flag markPendingInvoice put on moments ago, when the emission
 * it announced failed without anything the ticket could be waiting on (a
 * validation, ARCA saying no before a voucher was requested). Only the
 * flag of that same operation, and never while its claim remembers a
 * requested voucher: then ARCA may hold the factura and the flag stays.
 */
export const clearPendingInvoice = mutation({
  args: { saleId: v.id("sales"), operationId: v.string() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const sale = await ctx.db.get(args.saleId);
    if (
      !sale ||
      sale.orgId !== orgId ||
      sale.pendingInvoice?.operationId !== args.operationId
    ) {
      return;
    }
    const claim = await ctx.db
      .query("invoiceOperations")
      .withIndex("by_org_operation", (q) =>
        q.eq("orgId", orgId).eq("operationId", args.operationId),
      )
      .first();
    if (claim?.attempt) return;
    await ctx.db.patch(sale._id, { pendingInvoice: undefined });
  },
});

/**
 * The calling business's latest RECENT_LIMIT non-invoiced sales (devoluciones
 * included), newest first; the sales half of the register's dialog (see
 * `listRecentInvoices`).
 */
export const listRecentSales = query({
  args: {},
  handler: async (ctx) => {
    const orgId = await requireOrgId(ctx);
    const rows = await ctx.db
      .query("sales")
      .withIndex("by_org_createdAt", (q) => q.eq("orgId", orgId))
      .order("desc")
      // A sale that got its factura afterwards is listed as that factura.
      .filter((q) => q.eq(q.field("invoiceId"), undefined))
      .take(RECENT_LIMIT);
    return await withReturned(ctx, rows);
  },
});

/**
 * The calling business's non-invoiced sales (devoluciones included) with
 * `from <= createdAt < to`, newest first; the sales half of the history
 * page (see `listInvoices`).
 */
export const listSales = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, args) => {
    const orgId = await requireOrgId(ctx);
    const rows = await ctx.db
      .query("sales")
      .withIndex("by_org_createdAt", (q) =>
        q.eq("orgId", orgId).gte("createdAt", args.from).lt("createdAt", args.to),
      )
      .order("desc")
      .filter((q) => q.eq(q.field("invoiceId"), undefined))
      .take(HISTORY_DAY_LIMIT + 1);
    return await withReturned(ctx, rows);
  },
});
