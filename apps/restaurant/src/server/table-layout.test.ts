import { beforeEach, describe, expect, it } from "vitest";
import { getFunctionName } from "convex/server";
import { createFakeConvex, type FakeConvex } from "@arca-sdk/config/convex-fake";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import * as tables from "../../convex/tables";
import * as sections from "../../convex/sections";
import * as orders from "../../convex/orders";
import { toSlots, type Floor, type Slots } from "../lib/table-layout";

let db: FakeConvex;
let sectionId: Id<"sections">;
let tableId: Id<"tables">;

async function floor() {
  const result: Floor = await db.client.query(api.tables.listFloor, {});
  return result.sections.find((s) => s._id === sectionId)!;
}

function save(slots: Slots, layoutVersion = 1) {
  return db.client.mutation(api.tables.saveLayout, { sectionId, layoutVersion, slots });
}

beforeEach(async () => {
  db = createFakeConvex({
    schema,
    modules: { tables, sections, orders },
    functionName: getFunctionName,
    identity: { subject: "one", o: { id: "resto", rol: "admin" } },
  });
  sectionId = await db.client.mutation(api.sections.createSection, { name: "Salón" });
  tableId = await db.client.mutation(api.tables.createTable, { sectionId, number: 8 });
});

describe("section layout", () => {
  it("keeps the table and open order together across a swap and preserves gaps", async () => {
    await save([8, null, null, 9]);
    const orderId = await db.client.mutation(api.orders.openTable, { tableId });
    await save([9, null, null, 8], 2);
    const section = await floor();
    expect(toSlots(section.tables)).toEqual([9, null, null, 8]);
    expect(section.layoutVersion).toBe(3);
    expect(section.tables.find((t) => t.number === 8)).toMatchObject({
      _id: tableId,
      position: 3,
      state: "occupied",
    });
    expect(db.row(tableId)?.currentOrderId).toBe(orderId);
    expect(db.row(orderId)?.tableId).toBe(tableId);
  });

  it("persists one footprint per table, including while occupied, and releases cells on shrink", async () => {
    const orderId = await db.client.mutation(api.orders.openTable, { tableId });
    const big = { number: 8, columns: 3, rows: 2 };
    await save([big, null, null, 9]);
    expect(toSlots((await floor()).tables)).toEqual([big, null, null, 9]);
    expect(db.row(tableId)).toMatchObject({
      currentOrderId: orderId,
      columns: 3,
      rows: 2,
    });
    const add = (number: number) =>
      db.client.mutation(api.tables.createTable, { sectionId, number });
    const other = await add(10);
    expect(db.row(other)?.position).toEqual({ row: 0, column: 4 });
    await save([8, null, null, 9, 10], 3);
    expect(db.row(tableId)).toMatchObject({
      currentOrderId: orderId,
      columns: 1,
      rows: 1,
    });
    expect(db.row(await add(11))?.position).toEqual({ row: 0, column: 1 });
    expect(db.rows("orders")).toHaveLength(1);
  });

  it("round-trips tables spanning all five columns and leaves the next row free", async () => {
    const fullWidth = { number: 8, columns: 5, rows: 2 };
    await save([fullWidth]);
    expect(toSlots((await floor()).tables)).toEqual([fullWidth]);
    const id = await db.client.mutation(api.tables.createTable, { sectionId, number: 9 });
    expect(db.row(id)?.position).toEqual({ row: 2, column: 0 });
    expect((await floor()).tables.find((t) => t._id === id)?.position).toBe(10);
  });

  it("rejects overlaps, wrapping and malformed dimensions without updating the version", async () => {
    const big = { number: 8, columns: 2, rows: 3 };
    for (const draft of [
      [big, 9],
      [big, null, null, null, null, null, null, null, null, null, null, 9],
      [null, null, null, null, big],
      [{ ...big, columns: 6 }],
      [{ ...big, columns: 0 }],
      [{ ...big, columns: 1.2 }],
      [{ ...big, rows: -1 }],
      [{ ...big, rows: 5 }],
    ]) {
      await expect(save(draft)).rejects.toThrow(/grilla/);
    }
    expect((await floor()).layoutVersion).toBe(1);
    expect(toSlots((await floor()).tables)).toEqual([8]);
  });

  it("rolls back the entire draft if a removed table went into use", async () => {
    await db.client.mutation(api.orders.openTable, { tableId });
    await expect(save([12])).rejects.toThrow(/ocupada/);
    await db.client.mutation(api.orders.addItem, {
      tableId,
      quantity: 1,
      newItem: {
        name: "Café",
        category: "drink",
        unitPriceCents: 150000,
        saveToMenu: false,
      },
    });
    await db.client.mutation(api.orders.requestBill, { tableId });
    await expect(save([12])).rejects.toThrow(/por cobrar/);
    expect(toSlots((await floor()).tables)).toEqual([8]);
    expect((await floor()).layoutVersion).toBe(1);
  });

  it("rejects stale saves, including edits from Salón, and never packs gaps", async () => {
    await save([null, null, 8]);
    await expect(save([])).rejects.toThrow(/Cambió/);
    const id = await db.client.mutation(api.tables.createTable, {
      sectionId,
      number: 11,
    });
    expect(toSlots((await floor()).tables)).toEqual([11, null, 8]);
    await expect(save([], 2)).rejects.toThrow(/Cambió/);
    await db.client.mutation(api.tables.deleteTable, { tableId: id });
    await expect(save([11, 8], 3)).rejects.toThrow(/Cambió/);
    expect(toSlots((await floor()).tables)).toEqual([null, null, 8]);
    await save([], 4);
    expect(db.row(tableId)).toBeUndefined();
  });

  it("rejects duplicate numbers in a section or elsewhere in the restaurant", async () => {
    const patio = await db.client.mutation(api.sections.createSection, { name: "Patio" });
    await db.client.mutation(api.tables.createTable, { sectionId: patio, number: 9 });
    await expect(save([8, 10, 10])).rejects.toThrow(/Ya existe/);
    await expect(save([8, 9])).rejects.toThrow(/Ya existe/);
    for (const number of [0, -1, 1.5, 10000]) {
      await expect(save([number])).rejects.toThrow(/entero/);
    }
    expect(toSlots((await floor()).tables)).toEqual([8]);
  });

  it("restricts edits to cashiers of the restaurant", async () => {
    db.setIdentity({ subject: "two", o: { id: "resto", rol: "member" } });
    await expect(save([])).rejects.toThrow(/cajero/);
    db.setIdentity({ subject: "three", o: { id: "elsewhere", rol: "admin" } });
    await expect(save([])).rejects.toThrow(/inexistente/);
    expect(db.row(tableId)).toBeDefined();
  });
});
