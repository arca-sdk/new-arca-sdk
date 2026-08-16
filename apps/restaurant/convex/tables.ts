import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireCashier, requireOrg } from "./auth";
import { orderTotals, activeItems } from "./totals";

/**
 * The whole floor for the tables page: every section with its tables, and a
 * summary of the open order on each occupied table. One reactive query so the
 * grid updates live for every device in the restaurant.
 */
export const listFloor = query({
  args: {},
  handler: async (ctx) => {
    const { orgId, role } = await requireOrg(ctx);

    const [sections, tables, openOrders] = await Promise.all([
      ctx.db
        .query("sections")
        .withIndex("by_org", (q) => q.eq("orgId", orgId))
        .collect(),
      ctx.db
        .query("tables")
        .withIndex("by_org", (q) => q.eq("orgId", orgId))
        .collect(),
      ctx.db
        .query("orders")
        .withIndex("by_org_status", (q) =>
          q.eq("orgId", orgId).eq("status", "open"),
        )
        .collect(),
    ]);

    const orderByTable = new Map(openOrders.map((o) => [o.tableId, o]));

    return {
      role,
      sections: sections
        .sort((a, b) => a.name.localeCompare(b.name, "es"))
        .map((section) => ({
          _id: section._id,
          name: section.name,
          tables: tables
            .filter((t) => t.sectionId === section._id)
            .sort((a, b) => a.number - b.number)
            .map((table) => {
              const order = orderByTable.get(table._id);
              return {
                _id: table._id,
                number: table.number,
                state: table.state,
                summary: order
                  ? {
                      itemsCount: activeItems(order.items).reduce(
                        (sum, item) => sum + item.quantity,
                        0,
                      ),
                      totalCents: orderTotals(
                        order.items,
                        order.globalDiscountPercent,
                      ).totalCents,
                      openedAt: order.openedAt,
                      billRequestedAt: order.billRequestedAt ?? null,
                    }
                  : null,
              };
            }),
        })),
    };
  },
});

export const createTable = mutation({
  args: { sectionId: v.id("sections"), number: v.number() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const section = await ctx.db.get(args.sectionId);
    if (!section || section.orgId !== orgId) {
      throw new Error("Sección inexistente.");
    }
    if (
      !Number.isInteger(args.number) ||
      args.number <= 0 ||
      args.number > 9_999
    ) {
      throw new Error("El número de mesa debe ser un entero entre 1 y 9999.");
    }
    const existing = await ctx.db
      .query("tables")
      .withIndex("by_org_number", (q) =>
        q.eq("orgId", orgId).eq("number", args.number),
      )
      .unique();
    if (existing) {
      throw new Error(`Ya existe la mesa ${args.number}.`);
    }
    return await ctx.db.insert("tables", {
      orgId,
      sectionId: args.sectionId,
      number: args.number,
      state: "available",
    });
  },
});

/** Only free tables can go: an occupied one still owes its open order. */
export const deleteTable = mutation({
  args: { tableId: v.id("tables") },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const table = await ctx.db.get(args.tableId);
    if (!table || table.orgId !== orgId) {
      throw new Error("Mesa inexistente.");
    }
    if (table.state !== "available") {
      throw new Error(
        `No se puede eliminar la mesa ${table.number}: está ocupada o por cobrar.`,
      );
    }
    await ctx.db.delete(args.tableId);
  },
});
