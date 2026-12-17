import { beforeEach, describe, expect, it } from "vitest";
import { getFunctionName, type FunctionReturnType, makeFunctionReference } from "convex/server";
import { createFakeConvex, type FakeConvex } from "@arca-sdk/config/convex-fake";
import { api } from "../../convex/_generated/api";
import { mutation } from "../../convex/_generated/server";
import schema from "../../convex/schema";
import * as menu from "../../convex/menu";
import * as orders from "../../convex/orders";
import * as sections from "../../convex/sections";
import * as tables from "../../convex/tables";

let db: FakeConvex;
const dish = { name: "Ravioles", unitPriceCents: 850_000 };

// Model an order created before category names were snapshotted.
const legacyOrder = mutation({
  args: {},
  handler: async (ctx) => {
    const order = (await ctx.db.query("orders").first())!;
    await ctx.db.patch(order._id, {
      items: order.items.map((line) => ({ ...line, categoryLabel: undefined })),
    });
  },
});

beforeEach(() => {
  db = createFakeConvex({
    schema,
    modules: { menu, orders, sections, tables, fixtures: { legacyOrder } },
    functionName: getFunctionName,
    identity: { subject: "cashier", o: { id: "resto", rol: "admin" } },
  });
});

function create(name: string) {
  return db.client.mutation(api.menu.createCategory, { name });
}

type Categories = FunctionReturnType<typeof api.menu.listCategories>;

function list(): Promise<Categories> {
  return db.client.query(api.menu.listCategories);
}

function save(before: Categories, categories: Categories) {
  return db.client.mutation(api.menu.saveCategories, { before, categories });
}

async function openTable() {
  const sectionId = await db.client.mutation(api.sections.createSection, {
    name: "Salón",
  });
  const tableId = await db.client.mutation(api.tables.createTable, {
    sectionId,
    number: 1,
  });
  const orderId = await db.client.mutation(api.orders.openTable, { tableId });
  return { tableId, orderId };
}

describe("menu categories", () => {
  it("keeps defaults and lists a custom category before it has any items", async () => {
    const value = await create("  Pastas   caseras ");
    expect(await list()).toEqual([
      { value: "food", label: "Comida", archived: false },
      { value: "drink", label: "Bebida", archived: false },
      { value: "dessert", label: "Postre", archived: false },
      { value, label: "Pastas caseras", archived: false },
      { value: "other", label: "Otro", archived: false },
    ]);
    await expect(create("PASTAS caseras")).rejects.toThrow("Ya existe");
    await expect(create(" bebida ")).rejects.toThrow("Ya existe");
    await expect(create("   ")).rejects.toThrow("vacío");
    expect(db.rows("menuCategories")).toHaveLength(1);
  });

  it("lets waiters use categories and preserves them on lines after a menu edit", async () => {
    const category = await create("Pastas");
    const menuItemId = await db.client.mutation(api.menu.createMenuItem, {
      ...dish,
      category,
    });
    const { tableId, orderId } = await openTable();
    db.setIdentity({ subject: "waiter", o: { id: "resto", rol: "member" } });
    await expect(create("Extras")).rejects.toThrow("cajero");
    expect(await list()).toContainEqual({
      value: category,
      label: "Pastas",
      archived: false,
    });
    await db.client.mutation(api.orders.addItem, { tableId, quantity: 1, menuItemId });
    await db.client.mutation(api.orders.addItem, {
      tableId,
      quantity: 1,
      newItem: { ...dish, name: "Ñoquis", category, saveToMenu: true },
    });
    db.setIdentity({ subject: "cashier", o: { id: "resto", rol: "admin" } });
    await db.client.mutation(api.menu.updateMenuItem, {
      ...dish,
      menuItemId,
      category: "food",
      active: true,
    });
    expect(db.rows("menuItems")).toMatchObject([{ category: "food" }, { category }]);
    expect(db.row(orderId)?.items).toMatchObject([{ category }, { category }]);
  });

  it("scopes category names, listings and every assignment to the restaurant", async () => {
    const category = await create("Pastas");
    db.setIdentity({ subject: "other", o: { id: "other", rol: "admin" } });
    expect(await list()).toHaveLength(4);
    const local = await create("Pastas");
    const menuItemId = await db.client.mutation(api.menu.createMenuItem, {
      ...dish,
      category: "food",
    });
    const update = (value: string) =>
      db.client.mutation(api.menu.updateMenuItem, {
        ...dish,
        menuItemId,
        category: value,
        active: true,
      });
    await update(local);
    await expect(update(category)).rejects.toThrow("Categoría inexistente");
    expect(db.row(menuItemId)?.category).toBe(local);
    await expect(
      db.client.mutation(api.menu.createMenuItem, { ...dish, category }),
    ).rejects.toThrow("Categoría inexistente");
    const { tableId } = await openTable();
    await expect(
      db.client.mutation(api.orders.addItem, {
        tableId,
        quantity: 1,
        newItem: { ...dish, category, saveToMenu: false },
      }),
    ).rejects.toThrow("Categoría inexistente");
  });

  it("renames and reorders defaults and custom categories only in this restaurant", async () => {
    await create("Pastas");
    const before = await list();
    const [food, drink, dessert, pasta, other] = before;
    const next = [
      { ...pasta, label: "Pastas frescas" },
      drink,
      { ...food, label: "Principales" },
      other,
      dessert,
    ];
    await save(before, next);
    expect(await list()).toEqual(next);
    await expect(create("principales")).rejects.toThrow("Ya existe");
    await create("Entradas");
    expect((await list()).slice(0, 5)).toEqual(next);
    db.setIdentity({ subject: "other", o: { id: "other", rol: "admin" } });
    expect(await list()).toEqual([food, drink, dessert, other]);
  });

  it("archives and restores items without changing their flags or earlier orders", async () => {
    const { tableId } = await openTable();
    const menuItemId = await db.client.mutation(api.menu.createMenuItem, {
      ...dish,
      category: "food",
    });
    const orderDish = () =>
      db.client.mutation(api.orders.addItem, { tableId, menuItemId, quantity: 1 });
    await orderDish();
    const before = await list();
    const archived = [{ ...before[0], archived: true }, ...before.slice(1)];
    await save(before, archived);
    expect(await list()).toEqual(archived);
    await expect(orderDish()).rejects.toThrow("archivada");
    await expect(
      db.client.mutation(api.menu.createMenuItem, { ...dish, category: "food" }),
    ).rejects.toThrow("archivada");
    expect(db.row(menuItemId)?.active).toBe(true);
    const restored = [{ ...before[0], label: "Platos" }, ...before.slice(1)];
    await save(archived, restored);
    await orderDish();
    await save(restored, archived);
    const detail = await db.client.query(api.orders.getTableDetail, { tableId });
    expect(detail.order.items).toMatchObject([
      { category: "food", categoryLabel: "Comida" },
      { category: "food", categoryLabel: "Platos" },
    ]);
  });

  it("preserves legacy labels and blocks assigning archived custom categories", async () => {
    const { tableId } = await openTable();
    const pasta = await create("Pastas");
    const add = (category: string) =>
      db.client.mutation(api.orders.addItem, {
        tableId,
        quantity: 1,
        newItem: { ...dish, category, saveToMenu: true },
      });
    await add("food");
    await add(pasta);
    await db.client.mutation(makeFunctionReference<"mutation">("fixtures:legacyOrder"));
    const before = await list();
    const [food, drink, dessert, custom, other] = before;
    await save(before, [
      { ...food, label: "Principales" },
      drink,
      dessert,
      { ...custom, label: "Pastas caseras", archived: true },
      other,
    ]);
    const detail = await db.client.query(api.orders.getTableDetail, { tableId });
    expect(detail.order.items).toMatchObject([
      { categoryLabel: "Comida" },
      { categoryLabel: "Pastas" },
    ]);
    await expect(add(pasta)).rejects.toThrow("archivada");
    expect(db.rows("menuItems")).toHaveLength(2);
    const [first, second] = db.rows("menuItems");
    const move = (menuItemId: string, category: string) =>
      db.client.mutation(api.menu.updateMenuItem, {
        menuItemId, ...dish, category, active: true,
      });
    await expect(move(first._id, pasta)).rejects.toThrow("archivada");
    await move(second._id, "food");
    expect(db.row(second._id)?.category).toBe("food");
  });

  it("rejects unauthorized, stale, incomplete, foreign, and invalid drafts", async () => {
    db.setIdentity({ subject: "other", o: { id: "other", rol: "admin" } });
    const foreign = await create("Extras");
    db.setIdentity({ subject: "cashier", o: { id: "resto", rol: "admin" } });
    const before = await list();
    const [food, ...rest] = before;
    const change = (fields: Partial<typeof food>) => [{ ...food, ...fields }, ...rest];
    await expect(save(before, rest)).rejects.toThrow("no es válida");
    await expect(save(before, change({ value: foreign }))).rejects.toThrow("no es válida");
    await expect(save(before, change({ value: "drink" }))).rejects.toThrow("no es válida");
    await expect(save(before, change({ label: "   " }))).rejects.toThrow("vacío");
    await expect(save(before, change({ label: " BEBIDA " }))).rejects.toThrow("Ya existe");
    expect(await list()).toEqual(before);
    const next = change({ label: "Platos" });
    await save(before, next);
    await expect(save(before, before)).rejects.toThrow("cambió");
    db.setIdentity({ subject: "waiter", o: { id: "resto", rol: "member" } });
    await expect(save(next, before)).rejects.toThrow("cajero");
    expect(await list()).toEqual(next);
  });
});
