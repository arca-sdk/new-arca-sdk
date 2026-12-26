import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { requireCashier, requireOrg, type OrgSession } from "./auth";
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
 * The initial, read-only board needs one section's geometry and occupancy.
 * Leave orders, timers and private layout drafts to the live floor.
 */
export const previewSection = query({
  args: { section: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { orgId, role, userId } = await requireOrg(ctx);
    const sections = await ctx.db
      .query("sections")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const section =
      sections.find((s) => s._id === args.section) ??
      sections.sort((a, b) => a.name.localeCompare(b.name, "es"))[0];
    if (!section) return null;
    const tables = await ctx.db
      .query("tables")
      .withIndex("by_section", (q) => q.eq("sectionId", section._id))
      .collect();
    return {
      orgId,
      userId,
      role,
      name: section.name,
      tables: positioned(tables.filter((t) => t.orgId === orgId)).map(
        ({ number, position, columns, rows, state }) => ({
          number, position, columns, rows, state,
        }),
      ),
    };
  },
});

/**
 * The whole floor for the tables page: every section with its tables, and a
 * summary of the open order on each occupied table. One reactive query so the
 * grid updates live for every device in the restaurant.
 */
export const listFloor = query({
  args: {},
  handler: async (ctx) => {
    const { orgId, role, userId } = await requireOrg(ctx);

    const [sections, tables, openOrders, drafts] = await Promise.all([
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
      role === "cashier"
        ? ctx.db
            .query("layoutDrafts")
            .withIndex("by_owner", (q) =>
              q.eq("orgId", orgId).eq("userId", userId),
            )
            .collect()
        : [],
    ]);

    const draftBySection = new Map(
      drafts.map((draft) => [draft.sectionId, draft]),
    );
    const orderByTable = new Map(openOrders.map((o) => [o.tableId, o]));

    return {
      role,
      userId,
      sections: sections
        .sort((a, b) => a.name.localeCompare(b.name, "es"))
        .map((section) => ({
          _id: section._id,
          name: section.name,
          draft: draftBySection.get(section._id) ?? null,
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

// Single cells keep their number. Larger tables appear once, at the
// top-left cell, with the remaining cells left null.
const slotsValidator = v.array(
  v.union(
    v.number(),
    v.null(),
    v.object({
      number: v.number(),
      columns: v.number(),
      rows: v.number(),
    }),
  ),
);

function parseLayout(slots: Infer<typeof slotsValidator>) {
  const layout: Placement[] = [];
  const numbers = new Set<number>();
  for (const [position, slot] of slots.entries()) {
    if (slot === null) continue;
    const table =
      typeof slot === "number"
        ? { position, number: slot, columns: 1, rows: 1 }
        : { position, ...slot };
    checkNumber(table.number);
    if (numbers.has(table.number)) {
      throw new ConvexError(`Ya existe la mesa ${table.number}.`);
    }
    numbers.add(table.number);
    layout.push(table);
  }
  if (!occupancy(layout)) {
    throw new ConvexError(
      "Las mesas no pueden superponerse ni exceder la grilla.",
    );
  }
  return layout;
}

async function checkSection(
  ctx: MutationCtx,
  { orgId }: OrgSession,
  sectionId: Id<"sections">,
  version: number | null,
) {
  const section = await ctx.db.get(sectionId);
  if (!section || section.orgId !== orgId) {
    throw new ConvexError("Sección inexistente.");
  }
  if (version !== null && (section.layoutVersion ?? 0) !== version) {
    throw new ConvexError("Cambió la distribución. Volvé a abrir el editor.");
  }
}

// Each replacement gets a fresh id. An older tab cannot overwrite, publish
// or discard a newer draft. A failed transaction keeps the previous copy.
async function clearDraft(
  ctx: MutationCtx,
  { orgId, userId }: OrgSession,
  sectionId: Id<"sections">,
  draftId?: Id<"layoutDrafts">,
) {
  const current = await ctx.db
    .query("layoutDrafts")
    .withIndex("by_owner", (q) =>
      q.eq("orgId", orgId).eq("userId", userId).eq("sectionId", sectionId),
    )
    .unique();
  if (current?._id !== draftId) {
    throw new ConvexError("Cambió tu borrador. Volvé a abrir el editor.");
  }
  if (current) await ctx.db.delete(current._id);
}

export const saveLayoutDraft = mutation({
  args: {
    sectionId: v.id("sections"),
    layoutVersion: v.number(),
    draftId: v.optional(v.id("layoutDrafts")),
    slots: v.union(slotsValidator, v.null()),
  },
  handler: async (ctx, { sectionId, layoutVersion, draftId, slots }) => {
    const session = await requireCashier(ctx);
    // Discard remains possible after another cashier publishes.
    await checkSection(
      ctx,
      session,
      sectionId,
      slots === null ? null : layoutVersion,
    );
    await clearDraft(ctx, session, sectionId, draftId);
    if (slots === null) return null;
    return await ctx.db.insert("layoutDrafts", {
      orgId: session.orgId,
      userId: session.userId,
      sectionId,
      layoutVersion,
      layout: parseLayout(slots),
    });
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
    slots: slotsValidator,
    draftId: v.optional(v.id("layoutDrafts")),
  },
  handler: async (ctx, { sectionId, layoutVersion, slots, draftId }) => {
    const session = await requireCashier(ctx);
    const { orgId } = session;
    await checkSection(ctx, session, sectionId, layoutVersion);
    await clearDraft(ctx, session, sectionId, draftId);
    const layout = parseLayout(slots);

    const tables = await ctx.db
      .query("tables")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const byNumber = new Map(tables.map((t) => [t.number, t]));
    const placed = new Set<number>();
    for (const { position, number, columns, rows } of layout) {
      const table = byNumber.get(number);
      if (table && table.sectionId !== sectionId) {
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
