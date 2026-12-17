import { isValidIvaRateId } from "@arca-sdk/core/invoice";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { requireCashier, requireOrg } from "./auth";
import { menuCategoryValidator } from "./schema";

const MAX_PRICE_CENTS = 1_000_000_000;

type MenuCategory = Doc<"menuItems">["category"];
type BuiltIn = NonNullable<Doc<"menuCategories">["builtIn"]>;

const defaults: Record<BuiltIn, string> = {
  food: "Comida",
  drink: "Bebida",
  dessert: "Postre",
  other: "Otro",
};

function isBuiltIn(value: MenuCategory): value is BuiltIn {
  return Object.hasOwn(defaults, value);
}

const categoryOption = v.object({
  value: menuCategoryValidator,
  label: v.string(),
  archived: v.boolean(),
});

async function restaurantCategories(ctx: QueryCtx, orgId: string) {
  const rows = await ctx.db
    .query("menuCategories")
    .withIndex("by_org_builtin", (q) => q.eq("orgId", orgId))
    .collect();
  const byValue = new Map<MenuCategory, Doc<"menuCategories">>(
    rows.map((row) => [row.builtIn ?? row._id, row]),
  );
  // Before the first reorder, custom categories go above the catch-all.
  const values: MenuCategory[] = [
    "food",
    "drink",
    "dessert",
    ...rows.filter((row) => !row.builtIn).map((row) => row._id),
    "other",
  ];
  const position = (value: MenuCategory) =>
    byValue.get(value)?.position ?? Number.MAX_SAFE_INTEGER;
  const categories = values
    .sort((a, b) => position(a) - position(b))
    .map((value) => {
      const row = byValue.get(value);
      return {
        value,
        label: row?.displayName ?? (isBuiltIn(value) ? defaults[value] : row!.name),
        archived: row?.archived ?? false,
      };
    });
  return { categories, byValue };
}

export const listCategories = query({
  args: {},
  handler: async (ctx) => {
    const { orgId } = await requireOrg(ctx);
    return (await restaurantCategories(ctx, orgId)).categories;
  },
});

function categoryName(input: string, taken: Set<string>) {
  const name = input.trim().replace(/\s+/g, " ").normalize();
  if (!name) {
    throw new ConvexError("El nombre de la categoría no puede estar vacío.");
  }
  const key = name.toLowerCase();
  if (taken.has(key)) {
    throw new ConvexError(`Ya existe una categoría llamada "${name}".`);
  }
  return name;
}

export const createCategory = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const { orgId } = await requireCashier(ctx);
    const { categories } = await restaurantCategories(ctx, orgId);
    const taken = new Set(categories.map(({ label }) => label.toLowerCase()));
    const name = categoryName(args.name, taken);
    return await ctx.db.insert("menuCategories", { orgId, name });
  },
});

/** Save the whole ordered draft atomically, including name swaps. */
export const saveCategories = mutation({
  args: { before: v.array(categoryOption), categories: v.array(categoryOption) },
  handler: async (ctx, { before, categories }) => {
    const { orgId } = await requireCashier(ctx);
    const { categories: current, byValue } = await restaurantCategories(
      ctx,
      orgId,
    );
    if (
      current.length !== before.length ||
      current.some(
        ({ value, label, archived }, i) =>
          value !== before[i].value ||
          label !== before[i].label ||
          archived !== before[i].archived,
      )
    ) {
      throw new ConvexError(
        "La lista cambió. Volvé a abrir las categorías para ver los cambios.",
      );
    }
    const remaining = new Set(current.map((c) => c.value));
    if (
      current.length !== categories.length ||
      categories.some(({ value }) => !remaining.delete(value))
    ) {
      throw new ConvexError("La lista de categorías no es válida.");
    }

    const taken = new Set<string>();
    const reordered = categories.some((c, i) => c.value !== current[i].value);
    for (const [i, { value, label, archived }] of categories.entries()) {
      const displayName = categoryName(label, taken);
      taken.add(displayName.toLowerCase());
      const row = byValue.get(value);
      const position = reordered ? i : row?.position;
      if (
        position === row?.position &&
        displayName === current[i].label &&
        archived === current[i].archived &&
        value === current[i].value
      ) continue;
      const fields = { displayName, archived, position };
      if (row) {
        await ctx.db.patch(row._id, fields);
      } else if (isBuiltIn(value)) {
        await ctx.db.insert("menuCategories", {
          orgId,
          builtIn: value,
          name: defaults[value],
          ...fields,
        });
      }
    }
  },
});

/** Resolve a single category without loading the whole carta on every order. */
export async function requireMenuCategory(
  ctx: QueryCtx,
  orgId: string,
  category: MenuCategory,
) {
  const row = isBuiltIn(category)
    ? await ctx.db
        .query("menuCategories")
        .withIndex("by_org_builtin", (q) =>
          q.eq("orgId", orgId).eq("builtIn", category),
        )
        .unique()
    : await ctx.db.get(category);
  if (!row && isBuiltIn(category)) return defaults[category];
  // A built-in keeps its literal key. Its override row ID is not a second key.
  if (!row || row.orgId !== orgId || (row.builtIn && row.builtIn !== category)) {
    throw new ConvexError("Categoría inexistente.");
  }
  if (row.archived) {
    throw new ConvexError("La categoría está archivada.");
  }
  return row.displayName ?? row.name;
}

/** Lines from before category editing always used the original label. */
export async function orderLinesWithLabels(
  ctx: QueryCtx,
  order: Doc<"orders">,
) {
  if (order.items.every((line) => line.categoryLabel !== undefined)) {
    return order.items;
  }
  const { byValue } = await restaurantCategories(ctx, order.orgId);
  return order.items.map((line) => ({
    ...line,
    categoryLabel:
      line.categoryLabel ??
      (isBuiltIn(line.category)
        ? defaults[line.category]
        : byValue.get(line.category)?.name),
  }));
}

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
    await requireMenuCategory(ctx, orgId, args.category);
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
    // Existing archived items can still be edited or moved out.
    if (args.category !== item.category) {
      await requireMenuCategory(ctx, orgId, args.category);
    }
    await ctx.db.patch(args.menuItemId, {
      name: args.name.trim(),
      category: args.category,
      unitPriceCents: args.unitPriceCents,
      ivaRateId: args.ivaRateId,
      active: args.active,
    });
  },
});
