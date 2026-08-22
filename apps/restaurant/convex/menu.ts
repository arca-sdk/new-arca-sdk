import { isValidIvaRateId } from "@arca-sdk/core/invoice";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireCashier, requireOrg } from "./auth";
import { menuCategoryValidator } from "./schema";

const MAX_PRICE_CENTS = 1_000_000_000;

function validateItemFields(
  name: string,
  unitPriceCents: number,
  ivaRateId: number | undefined,
) {
  if (name.trim().length === 0) {
    throw new Error("El nombre del ítem no puede estar vacío.");
  }
  if (
    !Number.isInteger(unitPriceCents) ||
    unitPriceCents <= 0 ||
    unitPriceCents > MAX_PRICE_CENTS
  ) {
    throw new Error("El precio debe ser un entero positivo en centavos.");
  }
  if (ivaRateId !== undefined && !isValidIvaRateId(ivaRateId)) {
    throw new Error("Alícuota de IVA inválida.");
  }
}

/** The whole carta; inactive items are kept so old orders keep their context. */
export const listMenu = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireOrg(ctx);
    return await ctx.db
      .query("menuItems")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
  },
});

/**
 * Anyone on staff can create an item: this is what "create in flight" uses
 * when a waiter types something that isn't on the carta yet. Editing existing
 * items stays cashier-only (see updateMenuItem).
 */
export const createMenuItem = mutation({
  args: {
    name: v.string(),
    category: menuCategoryValidator,
    unitPriceCents: v.number(),
    ivaRateId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireOrg(ctx);
    validateItemFields(args.name, args.unitPriceCents, args.ivaRateId);
    return await ctx.db.insert("menuItems", {
      orgId,
      name: args.name.trim(),
      category: args.category,
      unitPriceCents: args.unitPriceCents,
      ivaRateId: args.ivaRateId,
      active: true,
    });
  },
});

export const updateMenuItem = mutation({
  args: {
    menuItemId: v.id("menuItems"),
    name: v.string(),
    category: menuCategoryValidator,
    unitPriceCents: v.number(),
    ivaRateId: v.optional(v.number()),
    active: v.boolean(),
  },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const item = await ctx.db.get(args.menuItemId);
    if (!item || item.orgId !== orgId) {
      throw new Error("Ítem inexistente.");
    }
    validateItemFields(args.name, args.unitPriceCents, args.ivaRateId);
    await ctx.db.patch(args.menuItemId, {
      name: args.name.trim(),
      category: args.category,
      unitPriceCents: args.unitPriceCents,
      ivaRateId: args.ivaRateId,
      active: args.active,
    });
  },
});
