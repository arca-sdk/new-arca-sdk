import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { requireCashier, requireOrg } from "./auth";
import { orderTotals, activeItems } from "./totals";
import {
  cellsOf,
  coordinates,
  firstEmpty,
  gridIndex,
  occupancy,
  type Placement,
} from "../src/lib/table-grid";

/** Unplaced tables from before the grid fill unused cells in number order. */
function positioned(tables: Doc<"tables">[]) {
  const sized = tables.map((table) => ({
    ...table,
    position: table.position === undefined ? undefined : gridIndex(table.position),
    columns: table.columns ?? 1,
    rows: table.rows ?? 1,
  }));
  const used = new Set(
    sized.flatMap((table) =>
      table.position === undefined
        ? []
        : cellsOf({ ...table, position: table.position }),
    ),
  );
  let next = 0;
  return sized
    .sort((a, b) => a.number - b.number)
    .map((table) => {
      while (used.has(next)) next++;
      return { ...table, position: table.position ?? next++ };
    });
}

function checkNumber(number: number) {
  if (!Number.isInteger(number) || number <= 0 || number > 9_999) {
    throw new ConvexError(
      "El número de mesa debe ser un entero entre 1 y 9999.",
    );
  }
}

function requireAvailable(table: Doc<"tables">) {
  if (table.state !== "available") {
    throw new ConvexError(
      `No se puede eliminar la mesa ${table.number}: está ocupada o por cobrar.`,
    );
  }
}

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
          layoutVersion: section.layoutVersion ?? 0,
          tables: positioned(
            tables.filter((t) => t.sectionId === section._id),
          ).map((table) => {
            const order = orderByTable.get(table._id);
            return {
              _id: table._id,
              number: table.number,
              position: table.position,
              columns: table.columns,
              rows: table.rows,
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
    checkNumber(args.number);
    const existing = await ctx.db
      .query("tables")
      .withIndex("by_org_number", (q) =>
        q.eq("orgId", orgId).eq("number", args.number),
      )
      .unique();
    if (existing) {
      throw new Error(`Ya existe la mesa ${args.number}.`);
    }
    const tables = await ctx.db
      .query("tables")
      .withIndex("by_section", (q) => q.eq("sectionId", section._id))
      .collect();
    const position = firstEmpty(occupancy(positioned(tables))!);
    await ctx.db.patch(section._id, {
      layoutVersion: (section.layoutVersion ?? 0) + 1,
    });
    return await ctx.db.insert("tables", {
      orgId,
      sectionId: args.sectionId,
      number: args.number,
      position: coordinates(position),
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
    requireAvailable(table);
    const section = await ctx.db.get(table.sectionId);
    if (!section || section.orgId !== orgId) {
      throw new Error("Sección inexistente.");
    }
    await ctx.db.patch(section._id, {
      layoutVersion: (section.layoutVersion ?? 0) + 1,
    });
    await ctx.db.delete(args.tableId);
  },
});

/**
 * Commit one section in a single transaction. Numbers are immutable and unique
 * in a restaurant. Moving or resizing only patches the rectangle, so its id,
 * order and history follow it even if it was removed and re-added in the draft.
 */
export const saveLayout = mutation({
  args: {
    sectionId: v.id("sections"),
    layoutVersion: v.number(),
    // Single cells keep their number. Larger tables appear once, at the
    // top-left cell, with the remaining cells left null.
    slots: v.array(
      v.union(
        v.number(),
        v.null(),
        v.object({
          number: v.number(),
          columns: v.number(),
          rows: v.number(),
        }),
      ),
    ),
  },
  handler: async (ctx, { sectionId, layoutVersion, slots }) => {
    const { orgId } = await requireCashier(ctx);
    const section = await ctx.db.get(sectionId);
    if (!section || section.orgId !== orgId) {
      throw new ConvexError("Sección inexistente.");
    }
    if ((section.layoutVersion ?? 0) !== layoutVersion) {
      throw new ConvexError(
        "Cambió la distribución. Cancelá y volvé a editar.",
      );
    }

    const layout: Placement[] = [];
    for (const [position, slot] of slots.entries()) {
      if (slot === null) continue;
      layout.push(
        typeof slot === "number"
          ? { position, number: slot, columns: 1, rows: 1 }
          : { position, ...slot },
      );
    }
    if (!occupancy(layout)) {
      throw new ConvexError(
        "Las mesas no pueden superponerse ni exceder la grilla.",
      );
    }

    const tables = await ctx.db
      .query("tables")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const byNumber = new Map(tables.map((t) => [t.number, t]));
    const placed = new Set<number>();
    for (const { position, number, columns, rows } of layout) {
      checkNumber(number);
      const table = byNumber.get(number);
      if (placed.has(number) || (table && table.sectionId !== sectionId)) {
        throw new ConvexError(`Ya existe la mesa ${number}.`);
      }
      placed.add(number);
      const anchor = coordinates(position);
      if (!table) {
        await ctx.db.insert("tables", {
          orgId,
          sectionId,
          number,
          position: anchor,
          columns,
          rows,
          state: "available",
        });
      } else if (
        typeof table.position !== "object" ||
        gridIndex(table.position) !== position ||
        (table.columns ?? 1) !== columns ||
        (table.rows ?? 1) !== rows
      ) {
        await ctx.db.patch(table._id, { position: anchor, columns, rows });
      }
    }
    for (const table of tables) {
      if (table.sectionId === sectionId && !placed.has(table.number)) {
        requireAvailable(table);
        await ctx.db.delete(table._id);
      }
    }
    await ctx.db.patch(sectionId, { layoutVersion: layoutVersion + 1 });
  },
});
