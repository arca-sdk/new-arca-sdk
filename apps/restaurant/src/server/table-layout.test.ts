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

it("keeps section names unique per restaurant when another cashier renames a section", async () => {
  const other = await db.client.mutation(api.sections.createSection, { name: "Patio" });
  await db.client.mutation(api.sections.renameSection, { sectionId: other, name: "Terraza" });

  db.setIdentity({ subject: "two", o: { id: "resto", rol: "admin" } });
  await expect(
    db.client.mutation(api.sections.renameSection, { sectionId, name: " TERRAZA " }),
  ).rejects.toThrow(/Ya existe/);
  expect((await floor()).name).toBe("Salón");

  await db.client.mutation(api.sections.renameSection, { sectionId, name: " SALÓN " });
  expect((await floor()).name).toBe("SALÓN");

  db.setIdentity({ subject: "two", o: { id: "elsewhere", rol: "admin" } });
  await db.client.mutation(api.sections.createSection, { name: "Terraza" });
});

describe("read-only floor preview", () => {
  it("uses the requested section or the same first section as the live floor", async () => {
    const patio = await db.client.mutation(api.sections.createSection, { name: "Patio" });
    await db.client.mutation(api.tables.createTable, { sectionId: patio, number: 3 });
    await db.client.mutation(api.orders.openTable, { tableId });
    const first = await db.client.query(api.tables.previewSection, {});
    expect(first.name).toBe("Patio");
    expect(first.tables.map((table: { number: number }) => table.number)).toEqual([3]);
    expect(await db.client.query(api.tables.previewSection, { section: sectionId })).toEqual({
      userId: "one",
      orgId: "resto",
      role: "cashier",
      name: "Salón",
      tables: [{ number: 8, state: "occupied", columns: 1, rows: 1, position: 0 }],
    });
  });

  it("checks membership before resolving a section from the URL", async () => {
    const preview = () => db.client.query(api.tables.previewSection, { section: sectionId });
    db.setIdentity({ subject: "two", o: { id: "resto", rol: "member" } });
    expect(await preview()).toMatchObject({ userId: "two", role: "waiter" });
    db.setIdentity({ subject: "two", o: { id: "elsewhere", rol: "admin" } });
    expect(await preview()).toBeNull();
    db.setIdentity(null);
    await expect(preview()).rejects.toThrow(/No autenticado/);
  });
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

  it("rejects stale saves, including direct table edits, and never packs gaps", async () => {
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

describe("private layout drafts", () => {
  function draft(slots: Slots | null, draftId?: Id<"layoutDrafts">) {
    return db.client.mutation(api.tables.saveLayoutDraft, {
      sectionId,
      slots,
      draftId,
      layoutVersion: 1,
    });
  }

  function publish(slots: Slots, draftId: Id<"layoutDrafts">) {
    return db.client.mutation(api.tables.saveLayout, {
      sectionId,
      slots,
      draftId,
      layoutVersion: 1,
    });
  }

  it("restores only the owner's draft and publishes the section in one step", async () => {
    const slots = [null, 8, { number: 9, columns: 2, rows: 2 }];
    const id = await draft(slots);
    const section = await floor();
    expect(section.layoutVersion).toBe(1);
    expect(toSlots(section.tables)).toEqual([8]);
    expect(toSlots(section.draft!.layout)).toEqual(slots);

    db.setIdentity({ subject: "one", o: { id: "resto", rol: "member" } });
    expect((await floor()).draft).toBeNull();
    await expect(draft(null, id)).rejects.toThrow(/cajero/);
    db.setIdentity({ subject: "one", o: { id: "another", rol: "admin" } });
    await expect(draft([], id)).rejects.toThrow(/inexistente/);
    db.setIdentity({ subject: "two", o: { id: "resto", rol: "admin" } });
    expect((await floor()).draft).toBeNull();
    await expect(draft(null, id)).rejects.toThrow(/borrador/);
    const other = await draft([8, 10]);

    db.setIdentity({ subject: "one", o: { id: "resto", rol: "admin" } });
    await publish(slots, id);
    expect((await floor()).draft).toBeNull();
    expect(toSlots((await floor()).tables)).toEqual(slots);
    expect((await floor()).layoutVersion).toBe(2);

    db.setIdentity({ subject: "two", o: { id: "resto", rol: "admin" } });
    await expect(publish([8, 10], other)).rejects.toThrow(/Cambió/);
    await expect(draft([8, 11], other)).rejects.toThrow(/Cambió/);
    expect((await floor()).draft?._id).toBe(other);
    await draft(null, other);
    expect((await floor()).draft).toBeNull();
    expect(toSlots((await floor()).tables)).toEqual(slots);
  });

  it("protects a newer revision against stale edits, discard and publish", async () => {
    const first = await draft([8, 9]);
    const second = await draft([8, 9, 10], first);
    await expect(draft([], first)).rejects.toThrow(/borrador/);
    await expect(draft(null, first)).rejects.toThrow(/borrador/);
    await expect(publish([8, 9], first)).rejects.toThrow(/borrador/);
    await expect(save([8])).rejects.toThrow(/borrador/);
    expect((await floor()).draft?._id).toBe(second);
    await draft(null, second);
    expect((await floor()).layoutVersion).toBe(1);
    expect(toSlots((await floor()).tables)).toEqual([8]);
  });

  it("keeps an empty draft when publishing would remove an occupied table", async () => {
    const id = await draft([]);
    await db.client.mutation(api.orders.openTable, { tableId });
    await expect(publish([], id)).rejects.toThrow(/ocupada/);
    expect((await floor()).draft).toMatchObject({ _id: id, layout: [] });
    expect((await floor()).tables[0]?.state).toBe("occupied");
  });

  it("rejects invalid drafts and removes saved copies when deleting a section", async () => {
    const id = await draft([8]);
    await expect(draft([8, 8], id)).rejects.toThrow(/existe/);
    await expect(draft([0], id)).rejects.toThrow(/entero/);
    await expect(draft([{ number: 8, columns: 2, rows: 2 }, 9], id)).rejects.toThrow(
      /grilla/,
    );
    expect((await floor()).draft?._id).toBe(id);
    await db.client.mutation(api.sections.deleteSection, { sectionId });
    expect(db.rows("layoutDrafts")).toEqual([]);
  });
});
