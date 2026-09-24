import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

/** Every table whose rows belong to a business, in the order they are moved. */
const OWNED_TABLES = [
  "arcaConfig",
  "wsaaTickets",
  "products",
  "catalogVersions",
  "promotions",
  "posSettings",
  "stockMovements",
  "invoices",
  "invoiceOperations",
  "sales",
  "dailyTotals",
  "productSales",
] as const;

const tableValidator = v.union(...OWNED_TABLES.map((table) => v.literal(table)));

/** Rows read per transaction; a product row is the widest, well under the limits. */
const PAGE_SIZE = 500;

/**
 * Hands everything a Clerk user owned to their organization, from when every
 * user was their own business. Run once per user, with the register closed:
 *
 *   npx convex run migrations:moveUserToOrg '{"userId": "user_…", "orgId": "org_…"}'
 *
 * It walks one table at a time, a page per transaction, and reschedules
 * itself until the last table is done (the log says so). Rows that already
 * belong to an organization are left alone, so a rerun changes nothing.
 */
export const moveUserToOrg = internalMutation({
  args: {
    userId: v.string(),
    orgId: v.string(),
    table: v.optional(tableValidator),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const table = args.table ?? OWNED_TABLES[0];
    const page = await ctx.db
      .query(table)
      .paginate({ numItems: PAGE_SIZE, cursor: args.cursor ?? null });

    let moved = 0;
    for (const row of page.page) {
      if (row.orgId !== undefined || row.userId !== args.userId) continue;
      await ctx.db.patch(row._id, { orgId: args.orgId, userId: undefined });
      moved++;
    }
    console.log(`${table}: ${moved} de ${page.page.length} filas pasaron a ${args.orgId}`);

    const next = page.isDone
      ? OWNED_TABLES[OWNED_TABLES.indexOf(table) + 1]
      : table;
    if (next === undefined) {
      console.log("moveUserToOrg: terminado.");
      return;
    }
    await ctx.scheduler.runAfter(0, internal.migrations.moveUserToOrg, {
      userId: args.userId,
      orgId: args.orgId,
      table: next,
      cursor: page.isDone ? undefined : page.continueCursor,
    });
  },
});
