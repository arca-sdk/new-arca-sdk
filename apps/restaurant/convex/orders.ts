import { ConvexError, v } from "convex/values";
import { isCreditNoteType } from "@arca-sdk/core/invoice";
import { mutation, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireCashier, requireOrg, type OrgSession } from "./auth";
import { orderLinesWithLabels, requireMenuCategory } from "./menu";
import {
  menuCategoryValidator,
  paymentMethodValidator,
  pendingInvoiceValidator,
} from "./schema";
import { activeItems, orderTotals } from "./totals";

type PendingInvoice = NonNullable<Doc<"orders">["pendingInvoice"]>;

/** Whether two pending facturas are the same request: claim, class and receiver. */
function samePendingInvoice(a: PendingInvoice, b: PendingInvoice): boolean {
  return (
    a.operationId === b.operationId &&
    a.invoiceClass === b.invoiceClass &&
    a.receptorCuit === b.receptorCuit &&
    a.receptorCondicionIVAId === b.receptorCondicionIVAId &&
    a.receptorDoc === b.receptorDoc
  );
}

const MAX_QUANTITY = 999;
const MAX_PRICE_CENTS = 1_000_000_000;

/** The caller's table, or throws; every handler goes through this gate. */
async function getOwnTable(
  ctx: QueryCtx,
  session: OrgSession,
  tableId: Id<"tables">,
): Promise<Doc<"tables">> {
  const table = await ctx.db.get(tableId);
  if (!table || table.orgId !== session.orgId) {
    throw new Error("Mesa inexistente.");
  }
  return table;
}

/** The table's open order, or throws when the table is free. */
async function getOpenOrder(
  ctx: QueryCtx,
  table: Doc<"tables">,
): Promise<Doc<"orders">> {
  const order = table.currentOrderId
    ? await ctx.db.get(table.currentOrderId)
    : null;
  if (!order || order.status !== "open") {
    throw new Error(`La mesa ${table.number} no tiene una comanda abierta.`);
  }
  return order;
}

/**
 * Everything the table page needs: the table, its section, the open order (if
 * any) and the bill math, in one reactive query.
 */
export const getTableDetail = query({
  args: { tableId: v.id("tables") },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const section = await ctx.db.get(table.sectionId);
    const order = table.currentOrderId
      ? await ctx.db.get(table.currentOrderId)
      : null;

    return {
      role: session.role,
      table: {
        _id: table._id,
        number: table.number,
        state: table.state,
        sectionId: table.sectionId,
        sectionName: section?.name ?? "",
      },
      order:
        order && order.status === "open"
          ? {
              _id: order._id,
              openedAt: order.openedAt,
              billRequestedAt: order.billRequestedAt ?? null,
              globalDiscountPercent: order.globalDiscountPercent ?? null,
              items: await orderLinesWithLabels(ctx, order),
              totals: orderTotals(order.items, order.globalDiscountPercent),
            }
          : null,
    };
  },
});

/** Seats guests: available → occupied with a fresh empty order. */
export const openTable = mutation({
  args: { tableId: v.id("tables") },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    if (table.state !== "available") {
      throw new Error(`La mesa ${table.number} ya está ocupada.`);
    }
    const section = await ctx.db.get(table.sectionId);
    const orderId = await ctx.db.insert("orders", {
      orgId: session.orgId,
      tableId: table._id,
      tableNumber: table.number,
      sectionName: section?.name ?? "",
      status: "open",
      openedBy: session.userId,
      openedAt: Date.now(),
      items: [],
    });
    await ctx.db.patch(table._id, {
      state: "occupied",
      currentOrderId: orderId,
    });
    return orderId;
  },
});

/**
 * Adds a line to the table's order — from the carta (`menuItemId`) or created
 * in flight (`newItem`; with `saveToMenu` it also lands on the carta for next
 * time). In this restaurant an added item is considered sent to the kitchen
 * immediately, so there is no pending/sent distinction: any removal afterwards
 * is a cashier void. Ordering more while the bill is out drops the table back
 * to occupied.
 */
export const addItem = mutation({
  args: {
    tableId: v.id("tables"),
    quantity: v.number(),
    menuItemId: v.optional(v.id("menuItems")),
    newItem: v.optional(
      v.object({
        name: v.string(),
        category: menuCategoryValidator,
        unitPriceCents: v.number(),
        saveToMenu: v.boolean(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);

    if (
      !Number.isInteger(args.quantity) ||
      args.quantity <= 0 ||
      args.quantity > MAX_QUANTITY
    ) {
      throw new Error("La cantidad debe ser un entero entre 1 y 999.");
    }
    if ((args.menuItemId === undefined) === (args.newItem === undefined)) {
      throw new Error("Indicá un ítem de la carta o uno nuevo, no ambos.");
    }

    let line: {
      menuItemId?: Id<"menuItems">;
      name: string;
      category: Doc<"menuItems">["category"];
      unitPriceCents: number;
      ivaRateId?: number;
    };

    if (args.menuItemId !== undefined) {
      const menuItem = await ctx.db.get(args.menuItemId);
      if (!menuItem || menuItem.orgId !== session.orgId || !menuItem.active) {
        throw new Error("Ese ítem ya no está disponible en la carta.");
      }
      line = {
        menuItemId: menuItem._id,
        name: menuItem.name,
        category: menuItem.category,
        unitPriceCents: menuItem.unitPriceCents,
        ivaRateId: menuItem.ivaRateId,
      };
    } else {
      const newItem = args.newItem!;
      const name = newItem.name.trim();
      if (name.length === 0) {
        throw new Error("El nombre del ítem no puede estar vacío.");
      }
      if (
        !Number.isInteger(newItem.unitPriceCents) ||
        newItem.unitPriceCents <= 0 ||
        newItem.unitPriceCents > MAX_PRICE_CENTS
      ) {
        throw new Error("El precio debe ser un entero positivo en centavos.");
      }
      let menuItemId: Id<"menuItems"> | undefined;
      if (newItem.saveToMenu) {
        menuItemId = await ctx.db.insert("menuItems", {
          orgId: session.orgId,
          name,
          category: newItem.category,
          unitPriceCents: newItem.unitPriceCents,
          active: true,
        });
      }
      line = {
        menuItemId,
        name,
        category: newItem.category,
        unitPriceCents: newItem.unitPriceCents,
      };
    }

    const categoryLabel = await requireMenuCategory(
      ctx,
      session.orgId,
      line.category,
    );
    await ctx.db.patch(order._id, {
      items: [
        ...order.items,
        {
          // Lines are append-only, so the index makes the id unique.
          lineId: `l${order.items.length}`,
          ...line,
          categoryLabel,
          quantity: args.quantity,
          addedBy: session.userId,
          addedAt: Date.now(),
        },
      ],
      // Ordering more reopens the bill.
      billRequestedAt: undefined,
    });
    if (table.state === "bill_requested") {
      await ctx.db.patch(table._id, { state: "occupied" });
    }
  },
});

/**
 * Cashier-only removal. The line is soft-voided, never deleted: who took what
 * off the bill stays on record (the standard POS loss trail).
 */
export const voidItem = mutation({
  args: {
    tableId: v.id("tables"),
    lineId: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const session = await requireCashier(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);

    const line = order.items.find((item) => item.lineId === args.lineId);
    if (!line) {
      throw new Error("Esa línea no existe en la comanda.");
    }
    if (line.voided) {
      throw new Error("Esa línea ya fue anulada.");
    }

    const reason = args.reason?.trim();
    await ctx.db.patch(order._id, {
      items: order.items.map((item) =>
        item.lineId === args.lineId
          ? {
              ...item,
              voided: {
                by: session.userId,
                at: Date.now(),
                reason: reason || undefined,
              },
            }
          : item,
      ),
    });
  },
});

/** The guests asked for the bill: occupied → bill_requested. */
export const requestBill = mutation({
  args: { tableId: v.id("tables") },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);
    if (table.state !== "occupied") {
      throw new Error(`La cuenta de la mesa ${table.number} ya fue pedida.`);
    }
    if (activeItems(order.items).length === 0) {
      throw new Error("La comanda está vacía: no hay nada que cobrar.");
    }
    await ctx.db.patch(table._id, { state: "bill_requested" });
    await ctx.db.patch(order._id, { billRequestedAt: Date.now() });
  },
});

/** The guests changed their mind: bill_requested → occupied. */
export const reopenBill = mutation({
  args: { tableId: v.id("tables") },
  handler: async (ctx, args) => {
    const session = await requireOrg(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);
    if (table.state !== "bill_requested") {
      throw new Error(`La cuenta de la mesa ${table.number} no está pedida.`);
    }
    await ctx.db.patch(table._id, { state: "occupied" });
    await ctx.db.patch(order._id, { billRequestedAt: undefined });
  },
});

/** Whole-bill percentage discount; `percent: null` clears it. Cashier-only. */
export const setDiscount = mutation({
  args: {
    tableId: v.id("tables"),
    percent: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    const session = await requireCashier(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);
    if (args.percent !== null) {
      if (
        !Number.isInteger(args.percent) ||
        args.percent < 1 ||
        args.percent > 99
      ) {
        throw new Error("El descuento debe ser un porcentaje entero de 1 a 99.");
      }
    }
    await ctx.db.patch(order._id, {
      globalDiscountPercent: args.percent ?? undefined,
    });
  },
});

/** Voids the whole visit without charging; frees the table. Cashier-only. */
export const cancelOrder = mutation({
  args: { tableId: v.id("tables"), reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const session = await requireCashier(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);
    const reason = args.reason?.trim();
    const now = Date.now();
    await ctx.db.patch(order._id, {
      status: "canceled",
      closedAt: now,
      closedBy: session.userId,
      items: order.items.map((item) =>
        item.voided
          ? item
          : {
              ...item,
              voided: { by: session.userId, at: now, reason: reason || undefined },
            },
      ),
    });
    await ctx.db.patch(table._id, {
      state: "available",
      currentOrderId: undefined,
    });
  },
});

/**
 * The approved factura already recorded for a comanda and for exactly this
 * total, if any: a settle whose close failed after ARCA approved, or a retry
 * that recorded it while another request was stalled. A comanda that has
 * one is not invoiced again.
 */
async function approvedFacturaOf(
  ctx: QueryCtx,
  orgId: string,
  orderId: Id<"orders">,
  totalCents: number,
): Promise<Doc<"invoices"> | undefined> {
  const emitted = await ctx.db
    .query("invoices")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .collect();
  return emitted.find(
    (row) =>
      row.orgId === orgId &&
      row.status === "approved" &&
      !isCreditNoteType(row.voucherType) &&
      Math.round(row.amount * 100) === totalCents,
  );
}

/**
 * What the settle server function needs before charging: the billable lines
 * (denormalized for ARCA) and the authoritative total. Cashier-only.
 */
export const getSettleInfo = query({
  args: { tableId: v.id("tables") },
  handler: async (ctx, args) => {
    const session = await requireCashier(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);
    const items = activeItems(order.items);
    if (items.length === 0) {
      throw new Error("La comanda está vacía: no hay nada que cobrar.");
    }
    const totals = orderTotals(order.items, order.globalDiscountPercent);
    const invoice = await approvedFacturaOf(
      ctx,
      session.orgId,
      order._id,
      totals.totalCents,
    );
    return {
      orderId: order._id,
      tableNumber: table.number,
      globalDiscountPercent: order.globalDiscountPercent ?? null,
      totals,
      /** The factura this comanda already has, to settle with instead of emitting another. */
      invoice: invoice
        ? {
            invoiceId: invoice._id,
            voucherType: invoice.voucherType,
            voucherNumber: invoice.voucherNumber,
            pointOfSale: invoice.pointOfSale,
            cae: invoice.cae,
            caeExpiration: invoice.caeExpiration,
          }
        : null,
      // The same lines a factura issued later bills (see invoiceableOrder).
      items: billableLines(order),
    };
  },
});

/** The lines of a comanda as its factura bills them: the ones that count. */
function billableLines(order: Doc<"orders">) {
  return activeItems(order.items).map((item) => ({
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    quantity: item.quantity,
    ivaRateId: item.ivaRateId,
  }));
}

/**
 * Settles the table: records the payment, closes the order and frees the
 * table. `expectedTotalCents` is what the cashier saw (and what any ARCA
 * invoice was emitted for); if the order changed in between, the close is
 * refused so nobody pays a total that no longer matches the comanda.
 *
 * A comanda closed without naming its factura still gets the one already
 * authorized for it, if there is one: a settle whose close failed after
 * ARCA approved, or a retry that recorded the factura while this request
 * was stalled. It is then neither left waiting on a factura nor offered
 * another one from the history.
 */
export const closeOrder = mutation({
  args: {
    tableId: v.id("tables"),
    /**
     * The comanda the cashier is charging. The table may have got another
     * one since (this one canceled, a new visit opened) for the same total.
     * Absent from server code deployed before it was sent.
     */
    orderId: v.optional(v.id("orders")),
    method: paymentMethodValidator,
    expectedTotalCents: v.number(),
    invoiceId: v.optional(v.id("invoices")),
    /**
     * The factura whose emission ended without ARCA's answer: the table is
     * settled anyway and the factura retried from the history (see the
     * schema).
     */
    pendingInvoice: v.optional(pendingInvoiceValidator),
  },
  handler: async (ctx, args) => {
    const session = await requireCashier(ctx);
    const table = await getOwnTable(ctx, session, args.tableId);
    const order = await getOpenOrder(ctx, table);
    if (args.orderId !== undefined && args.orderId !== order._id) {
      throw new ConvexError(
        `La mesa ${table.number} ya tiene otra comanda: la que estabas cobrando se cerró o se canceló. Revisá y volvé a intentar.`,
      );
    }

    const totals = orderTotals(order.items, order.globalDiscountPercent);
    if (totals.totalCents !== args.expectedTotalCents) {
      throw new Error(
        `La comanda de la mesa ${table.number} cambió mientras cobrabas: el total ahora es distinto. Revisá y volvé a intentar.`,
      );
    }

    const invoiceId =
      args.invoiceId ??
      (await approvedFacturaOf(ctx, session.orgId, order._id, totals.totalCents))
        ?._id;

    await ctx.db.patch(order._id, {
      status: "closed",
      closedAt: Date.now(),
      closedBy: session.userId,
      payment: { method: args.method, totalCents: totals.totalCents },
      invoiceId,
      // A comanda settled with its factura is not waiting on one.
      pendingInvoice: invoiceId === undefined ? args.pendingInvoice : undefined,
    });
    await ctx.db.patch(table._id, {
      state: "available",
      currentOrderId: undefined,
    });
    return { totalCents: totals.totalCents };
  },
});

/**
 * A settled comanda a factura may still be issued for: the caller's, paid,
 * with lines, and not invoiced yet. With the lines the factura bills and
 * the total the table paid, which the factura must match.
 */
export async function invoiceableOrder(
  ctx: QueryCtx,
  orgId: string,
  id: Id<"orders">,
) {
  const order = await ctx.db.get(id);
  if (
    !order ||
    order.orgId !== orgId ||
    order.status !== "closed" ||
    order.invoiceId !== undefined ||
    order.payment === undefined
  ) {
    return null;
  }
  const items = billableLines(order);
  if (items.length === 0) return null;
  return {
    orderId: order._id,
    tableNumber: order.tableNumber,
    closedAt: order.closedAt ?? order.openedAt,
    globalDiscountPercent: order.globalDiscountPercent,
    items,
    totalCents: order.payment.totalCents,
    pendingInvoice: order.pendingInvoice,
  };
}

/** A settled comanda as its factura needs it; null when it admits none (see invoiceableOrder). */
export const getInvoiceableOrder = query({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    return await invoiceableOrder(ctx, orgId, args.orderId);
  },
});

/**
 * Marks a settled comanda as waiting on the factura about to be asked of
 * ARCA, when the cashier invoices it from the history. It runs before the
 * request, so a comanda whose factura ARCA may hold always says so, and the
 * retry knows which request to repeat. The flag also says which operation
 * claim is invoicing the comanda: a pending one is never replaced (that
 * would forget the claim that knows which voucher to look up), and a caller
 * holding a different claim, or about to send a different class or receiver
 * than the flag names, is refused. The refusal is a ConvexError so its text
 * reaches the cashier in production.
 */
export const markPendingInvoice = mutation({
  args: { orderId: v.id("orders"), pendingInvoice: pendingInvoiceValidator },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const found = await invoiceableOrder(ctx, orgId, args.orderId);
    if (!found) throw new Error("Esa comanda ya tiene su factura.");
    const pending = found.pendingInvoice;
    if (!pending) {
      await ctx.db.patch(found.orderId, { pendingInvoice: args.pendingInvoice });
    } else if (!samePendingInvoice(pending, args.pendingInvoice)) {
      // Another request flagged this comanda after this one read it. Under
      // another claim, the two do not see each other; under the same one,
      // the retry would repeat the flag's class and receiver, not the ones
      // this request is about to send. Either way this one must stop here,
      // before ARCA is asked, or the comanda could end up with two facturas.
      throw new ConvexError(
        "Ya hay una factura en curso para esta comanda. Esperá a que termine y volvé a intentar.",
      );
    }
  },
});

/**
 * Takes back a flag markPendingInvoice put on moments ago, when the emission
 * it announced failed without anything the comanda could be waiting on (a
 * validation, ARCA saying no before a voucher was requested). Only the flag
 * of that same operation, and never while its claim remembers a requested
 * voucher: then ARCA may hold the factura and the flag stays.
 */
export const clearPendingInvoice = mutation({
  args: { orderId: v.id("orders"), operationId: v.string() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const order = await ctx.db.get(args.orderId);
    if (
      !order ||
      order.orgId !== orgId ||
      order.pendingInvoice?.operationId !== args.operationId
    ) {
      return;
    }
    const claim = await ctx.db
      .query("invoiceOperations")
      .withIndex("by_org_operation", (q) =>
        q.eq("orgId", orgId).eq("operationId", args.operationId),
      )
      .unique();
    if (claim?.attempt) return;
    await ctx.db.patch(order._id, { pendingInvoice: undefined });
  },
});

/** How many visits the history shows, and how many comandas waiting on a factura besides. */
const HISTORY_LIMIT = 50;

/**
 * Recent settled/canceled visits, newest first, for the cashier's history.
 * A comanda waiting on its factura stays listed however many visits came
 * after it: the history is the only place its factura is retried from.
 */
export const listRecentOrders = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireCashier(ctx);
    const [closed, canceled, waiting] = await Promise.all([
      ctx.db
        .query("orders")
        .withIndex("by_org_status", (q) =>
          q.eq("orgId", orgId).eq("status", "closed"),
        )
        .order("desc")
        .take(50),
      ctx.db
        .query("orders")
        .withIndex("by_org_status", (q) =>
          q.eq("orgId", orgId).eq("status", "canceled"),
        )
        .order("desc")
        .take(50),
      // Rows without the flag sort before every operation id.
      ctx.db
        .query("orders")
        .withIndex("by_org_pendingInvoice", (q) =>
          q.eq("orgId", orgId).gt("pendingInvoice.operationId", ""),
        )
        .take(HISTORY_LIMIT),
    ]);
    const recent = [...closed, ...canceled]
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
      .slice(0, HISTORY_LIMIT);
    const listed = new Set(recent.map((order) => order._id));
    const older = waiting
      .filter((order) => !listed.has(order._id))
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
    return [...recent, ...older]
      .map((order) => ({
        _id: order._id,
        tableNumber: order.tableNumber,
        sectionName: order.sectionName,
        status: order.status,
        openedAt: order.openedAt,
        closedAt: order.closedAt ?? null,
        payment: order.payment ?? null,
        invoiceId: order.invoiceId ?? null,
        /** The factura the comanda is waiting on: what the retry repeats. */
        pendingInvoice: order.pendingInvoice
          ? {
              invoiceClass: order.pendingInvoice.invoiceClass,
              receptor:
                order.pendingInvoice.receptorCuit ??
                order.pendingInvoice.receptorDoc ??
                null,
            }
          : null,
        totals: orderTotals(order.items, order.globalDiscountPercent),
        itemsCount: activeItems(order.items).reduce(
          (sum, item) => sum + item.quantity,
          0,
        ),
      }));
  },
});
