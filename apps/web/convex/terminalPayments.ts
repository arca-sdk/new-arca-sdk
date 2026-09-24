import { v, type Infer } from "convex/values";
import {
  canTransition,
  needsAttention,
  sameTerminalRequest,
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
import type { Doc, Id } from "./_generated/dataModel";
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
 * Opens a charge before it is sent to the vendor, so the order can never
 * outlive the row that follows it. Idempotent on `operationId`: a charge for
 * the same operation that still needs attention (waiting on the device, to
 * be verified, or paid but not invoiced) or that the customer already paid
 * (approved and invoiced, or refunded) is returned instead of a second one
 * being opened, so a replay can never ask the customer to pay twice. Only a
 * charge that settled unpaid (failed, canceled, expired) lets a new one
 * open. The replay must be the same charge: a different terminal, amount
 * or frozen request under the same key is refused rather than answered
 * with the earlier charge, which would invoice something else than what
 * the form shows. The caller sends the order when the row comes back
 * without `orderId`.
 */
export const open = mutation({
  args: {
    reference: v.string(),
    operationId: v.string(),
    terminalId: v.string(),
    amountCents: v.number(),
    expiresAt: v.number(),
    request: terminalInvoiceRequestValidator,
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const previous = await ctx.db
      .query("terminalPayments")
      .withIndex("by_user_operation", (q) =>
        q.eq("userId", userId).eq("operationId", args.operationId),
      )
      .collect();
    const current = previous.find(
      (row) =>
        needsAttention(row) ||
        row.status === "approved" ||
        row.status === "refunded",
    );
    if (current) {
      if (
        current.terminalId !== args.terminalId ||
        current.amountCents !== args.amountCents ||
        !sameTerminalRequest(current.request, args.request)
      ) {
        throw new Error(
          "Ya hay un cobro con Point para este importe con otra terminal u " +
            "otros datos de factura. Terminalo o descartalo desde «Cobros con " +
            "Point sin terminar» antes de mandar otro.",
        );
      }
      return current;
    }
    if (!Number.isInteger(args.amountCents) || args.amountCents <= 0) {
      throw new Error("El importe debe ser un entero positivo en centavos.");
    }
    if (args.request.amountCents !== args.amountCents) {
      throw new Error(
        "El importe a facturar debe coincidir con el importe enviado a la terminal.",
      );
    }
    const now = Date.now();
    const id = await ctx.db.insert("terminalPayments", {
      userId,
      provider: "mercadopago_point",
      status: "pending",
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

/** Most unfinished charges the list shows, and how far back it looks for them. */
const UNFINISHED_LIMIT = 50;
const UNFINISHED_SCAN_LIMIT = 2000;

/**
 * The caller's charges that still need attention (see needsAttention),
 * newest first. Finished charges do not count against the limit, so a busy
 * register cannot push a paid-but-uninvoiced charge out of sight; only the
 * scan itself is bounded, and that far back a charge is history.
 */
export const listUnfinished = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const unfinished: Doc<"terminalPayments">[] = [];
    let scanned = 0;
    for await (const row of ctx.db
      .query("terminalPayments")
      .withIndex("by_user_createdAt", (q) => q.eq("userId", userId))
      .order("desc")) {
      if (row.dismissedAt === undefined && needsAttention(row)) {
        unfinished.push(row);
      }
      scanned += 1;
      if (
        unfinished.length >= UNFINISHED_LIMIT ||
        scanned >= UNFINISHED_SCAN_LIMIT
      ) {
        break;
      }
    }
    return unfinished;
  },
});

/**
 * What the server learned from the vendor: the order just created (with its
 * `orderId`, which links the webhook to the row from then on) or a GET on it.
 */
export const applyOrder = mutation({
  args: {
    reference: v.string(),
    orderId: v.optional(v.string()),
    status: terminalPaymentStatusValidator,
    statusDetail: v.optional(v.string()),
    payment: v.optional(paymentInfoValidator),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const row = await byReference(ctx, userId, args.reference);
    if (!row) throw new Error("No se encontró el cobro.");
    if (args.orderId !== undefined && row.orderId === undefined) {
      await ctx.db.patch(row._id, { orderId: args.orderId });
    }
    return await applyUpdate(ctx, row, args);
  },
});

/**
 * Links the voucher ARCA answered about to the charge paid under its
 * operation key, in the transaction that records it (see
 * invoices.recordInvoice), so the charge is done with as soon as the
 * factura exists. A charge already holding an approved factura is left
 * alone; one whose attempt was rejected takes the new outcome.
 */
export async function linkChargeToInvoice(
  ctx: MutationCtx,
  userId: string,
  operationId: string,
  outcome: { invoiceId: Id<"invoices">; invoiceStatus: "approved" | "rejected" },
): Promise<void> {
  const charges = await ctx.db
    .query("terminalPayments")
    .withIndex("by_user_operation", (q) =>
      q.eq("userId", userId).eq("operationId", operationId),
    )
    .collect();
  const charge = charges.find(
    (row) => row.status === "approved" && row.invoiceStatus !== "approved",
  );
  if (!charge) return;
  await ctx.db.patch(charge._id, {
    ...outcome,
    invoiceError: undefined,
    updatedAt: Date.now(),
  });
}

/**
 * Links the emission outcome to the charge from the server function that
 * ran it: the voucher (a replay of one recorded before the charge existed
 * is the only case recordInvoice could not link), or why the emission
 * could not run. Omitting `invoiceError` clears a previous one, so a retry
 * starts clean.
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
