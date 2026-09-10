import { v, type Infer } from "convex/values";
import {
  canTransition,
  type PaymentInfo,
} from "@arca-sdk/payments/lib/terminal-payment";
import { requireUserId } from "./auth";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  paymentInfoValidator,
  terminalInvoiceRequestValidator,
  terminalPaymentStatusValidator,
} from "./schema";

function byReference(ctx: QueryCtx, userId: string, reference: string) {
  return ctx.db
    .query("terminalPayments")
    .withIndex("by_user_reference", (q) =>
      q.eq("userId", userId).eq("reference", reference),
    )
    .unique();
}

/** Keeps every fact already known; the webhook and the GET report different subsets. */
function mergePayment(
  current: PaymentInfo | undefined,
  incoming: PaymentInfo | undefined,
): PaymentInfo | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  const merged: PaymentInfo = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined) {
      (merged as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

type StatusUpdate = {
  status: Infer<typeof terminalPaymentStatusValidator>;
  statusDetail?: string;
  payment?: PaymentInfo;
};

/**
 * Applies a vendor status update to a row. Webhooks and polls race each
 * other, so a stale "pending" never overwrites an "approved" (see
 * canTransition); payment details are merged either way.
 */
async function applyUpdate(
  ctx: MutationCtx,
  row: Doc<"terminalPayments">,
  update: StatusUpdate,
): Promise<Doc<"terminalPayments">> {
  const advance = canTransition(row.status, update.status);
  await ctx.db.patch(row._id, {
    ...(advance
      ? {
          status: update.status,
          statusDetail: update.statusDetail ?? row.statusDetail,
        }
      : {}),
    payment: mergePayment(row.payment, update.payment),
    updatedAt: Date.now(),
  });
  return (await ctx.db.get(row._id))!;
}

/**
 * Records a charge just created at the vendor. Idempotent on `reference`:
 * a replay returns the row already stored.
 */
export const create = mutation({
  args: {
    reference: v.string(),
    operationId: v.string(),
    orderId: v.string(),
    terminalId: v.string(),
    amountCents: v.number(),
    status: terminalPaymentStatusValidator,
    statusDetail: v.optional(v.string()),
    expiresAt: v.number(),
    request: terminalInvoiceRequestValidator,
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const existing = await byReference(ctx, userId, args.reference);
    if (existing) return existing;
    if (!Number.isInteger(args.amountCents) || args.amountCents <= 0) {
      throw new Error("El importe debe ser un entero positivo en centavos.");
    }
    const now = Date.now();
    const id = await ctx.db.insert("terminalPayments", {
      userId,
      provider: "mercadopago_point",
      createdAt: now,
      updatedAt: now,
      ...args,
    });
    return (await ctx.db.get(id))!;
  },
});

/** One charge of the caller, followed live by the register. */
export const getByReference = query({
  args: { reference: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    return await byReference(ctx, userId, args.reference);
  },
});

/**
 * The caller's recent charges that still need attention: waiting on the
 * device, waiting for the cashier to verify, or paid without an approved
 * factura. Bounded to the latest 50 charges; older ones are history.
 */
export const listUnfinished = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const recent = await ctx.db
      .query("terminalPayments")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(50);
    return recent.filter(
      (row) =>
        row.dismissedAt === undefined &&
        (row.status === "pending" ||
          row.status === "action_required" ||
          (row.status === "approved" && row.invoiceStatus !== "approved")),
    );
  },
});

/** What the server learned from the vendor (a GET on the order). */
export const applyOrder = mutation({
  args: {
    reference: v.string(),
    status: terminalPaymentStatusValidator,
    statusDetail: v.optional(v.string()),
    payment: v.optional(paymentInfoValidator),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const row = await byReference(ctx, userId, args.reference);
    if (!row) throw new Error("No se encontró el cobro.");
    return await applyUpdate(ctx, row, args);
  },
});

/**
 * Links the emission outcome to the charge. Omitting `invoiceError` clears a
 * previous one, so a retry starts clean.
 */
export const linkInvoice = mutation({
  args: {
    reference: v.string(),
    invoiceId: v.optional(v.id("invoices")),
    invoiceStatus: v.optional(
      v.union(v.literal("approved"), v.literal("rejected")),
    ),
    invoiceError: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const row = await byReference(ctx, userId, args.reference);
    if (!row) throw new Error("No se encontró el cobro.");
    await ctx.db.patch(row._id, {
      ...(args.invoiceId !== undefined ? { invoiceId: args.invoiceId } : {}),
      ...(args.invoiceStatus !== undefined
        ? { invoiceStatus: args.invoiceStatus }
        : {}),
      invoiceError: args.invoiceError,
      updatedAt: Date.now(),
    });
    return (await ctx.db.get(row._id))!;
  },
});

/** Hides a charge from the unfinished list; nothing is sent to the vendor. */
export const dismiss = mutation({
  args: { reference: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const row = await byReference(ctx, userId, args.reference);
    if (!row) throw new Error("No se encontró el cobro.");
    await ctx.db.patch(row._id, { dismissedAt: Date.now(), updatedAt: Date.now() });
  },
});

/**
 * The webhook's write. Internal because the HTTP action has no user: the
 * order id, verified by the delivery's signature, is the only key. Returns
 * whether a row matched (an unknown order is acknowledged and logged).
 */
export const applyWebhook = internalMutation({
  args: {
    orderId: v.string(),
    status: terminalPaymentStatusValidator,
    statusDetail: v.optional(v.string()),
    payment: v.optional(paymentInfoValidator),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("terminalPayments")
      .withIndex("by_order", (q) => q.eq("orderId", args.orderId))
      .unique();
    if (!row) return false;
    await applyUpdate(ctx, row, args);
    return true;
  },
});
