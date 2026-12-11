import { describe, expect, it } from "vitest";
import { createFakeConvex } from "./convex-fake.ts";

/** A one-table schema and two functions, shaped as convex/server builds them. */
const schema = {
  tables: {
    notes: {
      validator: {
        json: {
          type: "object",
          value: {
            text: { fieldType: { type: "string" }, optional: false },
            done: { fieldType: { type: "boolean" }, optional: true },
          },
        },
      },
      " indexes": () => [{ indexDescriptor: "by_text", fields: ["text"] }],
    },
  },
};

function registered(kind: "query" | "mutation", handler: (ctx: any, args: any) => unknown) {
  return {
    [kind === "query" ? "isQuery" : "isMutation"]: true,
    exportArgs: () =>
      JSON.stringify({ type: "object", value: { text: { fieldType: { type: "string" }, optional: false } } }),
    _handler: handler,
  };
}

const modules = {
  notes: {
    add: registered("mutation", async (ctx, args) => ctx.db.insert("notes", { text: args.text })),
    addThenFail: registered("mutation", async (ctx, args) => {
      await ctx.db.insert("notes", { text: args.text });
      throw new Error("después de escribir");
    }),
    addFromQuery: registered("query", async (ctx, args) => ctx.db.insert("notes", { text: args.text })),
    byText: registered("query", async (ctx, args) =>
      ctx.db.query("notes").withIndex("by_text", (q: any) => q.eq("text", args.text)).unique(),
    ),
  },
};

function fake() {
  return createFakeConvex({
    schema,
    modules,
    functionName: (reference: never) => reference as unknown as string,
    identity: { subject: "user_1" },
  });
}

describe("createFakeConvex", () => {
  it("runs a function's handler and reads back what it wrote", async () => {
    const convex = fake();
    const id = await convex.client.mutation("notes:add", { text: "hola" });
    expect(await convex.client.query("notes:byText", { text: "hola" })).toMatchObject({ _id: id, text: "hola" });
  });

  it("refuses arguments the function's validator does not know", async () => {
    await expect(fake().client.mutation("notes:add", { text: "hola", extra: 1 })).rejects.toThrow(
      'notes:add args: unexpected field "extra"',
    );
  });

  it("undoes the writes of a mutation that throws", async () => {
    const convex = fake();
    await expect(convex.client.mutation("notes:addThenFail", { text: "hola" })).rejects.toThrow(
      "después de escribir",
    );
    expect(convex.rows("notes")).toEqual([]);
  });

  it("runs calls one at a time, so a rollback never undoes a call made meanwhile", async () => {
    const convex = fake();
    const failing = convex.client.mutation("notes:addThenFail", { text: "uno" });
    const kept = convex.client.mutation("notes:add", { text: "dos" });
    await expect(failing).rejects.toThrow("después de escribir");
    await kept;
    expect(convex.rows("notes")).toMatchObject([{ text: "dos" }]);
  });

  it("does not let a query write", async () => {
    await expect(fake().client.query("notes:addFromQuery", { text: "hola" })).rejects.toThrow(
      "A query cannot write",
    );
  });
});
