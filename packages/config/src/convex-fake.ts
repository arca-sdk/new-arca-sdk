/**
 * An in-memory stand-in for a Convex deployment, for unit tests that run an
 * app's real queries and mutations (their `_handler`) the way its server
 * code calls them through ConvexHttpClient: `client.query(api.x.y, args)`.
 *
 * Arguments are checked against each function's validator and every write
 * against the schema, so a call the deployment would refuse (a field the
 * validator does not know) or a row it would refuse fails the test as it
 * would fail in production. Values cross as JSON, as over the wire: fields
 * set to `undefined` are dropped, and a handler returning nothing answers
 * `null`.
 *
 * As in Convex, a mutation that throws leaves nothing written, and a query
 * cannot write. Not a full Convex otherwise: calls run one at a time, and
 * queries support what the apps use — `withIndex` ranges, `order`, `filter`
 * by (in)equality, and `take`/`first`/`unique`/`collect`.
 * It imports nothing from `convex`, so the caller hands in the app's own
 * `getFunctionName` and schema.
 */

/** A validator as Convex serializes it (`validator.json`, `exportArgs()`). */
interface ValidatorJson {
  type: string;
  value?: unknown;
  tableName?: string;
}

interface FieldJson {
  fieldType: ValidatorJson;
  optional: boolean;
}

/** What the fake reads of an app's `defineSchema(...)` result. */
export interface FakeSchema {
  tables: Record<
    string,
    {
      /** Read for its (internal) `json` form. */
      validator: unknown;
      " indexes"(): { indexDescriptor: string; fields: string[] }[];
    }
  >;
}

export interface FakeConvexOptions {
  schema: FakeSchema;
  /** The app's convex modules by path, e.g. `{ sales: await import("../convex/sales") }`. */
  modules: Record<string, Record<string, unknown>>;
  /** `getFunctionName` from the app's `convex/server`. */
  functionName: (reference: never) => string;
  /** What `ctx.auth.getUserIdentity()` answers; null for no session. */
  identity: Record<string, unknown> | null;
}

type Row = Record<string, unknown> & { _id: string; _creationTime: number };

interface RegisteredFunction {
  isQuery?: boolean;
  isMutation?: boolean;
  exportArgs(): string;
  _handler(ctx: unknown, args: unknown): unknown;
}

export interface FakeConvex {
  /** What the server code holds as its ConvexHttpClient. */
  client: {
    query(reference: unknown, args?: Record<string, unknown>): Promise<any>;
    mutation(reference: unknown, args?: Record<string, unknown>): Promise<any>;
  };
  /** A table's rows, oldest first, for assertions. */
  rows(table: string): Row[];
  /** One row by id, for assertions. */
  row(id: string): Row | undefined;
  /** Swaps the caller, as another session would. */
  setIdentity(identity: Record<string, unknown> | null): void;
}

export function createFakeConvex(options: FakeConvexOptions): FakeConvex {
  const tables = new Map<string, Map<string, Row>>(
    Object.keys(options.schema.tables).map((name) => [name, new Map()]),
  );
  let identity = options.identity;
  let lastId = 0;
  let lastCreationTime = 0;

  function table(name: string): Map<string, Row> {
    const rows = tables.get(name);
    if (!rows) throw new Error(`Unknown table "${name}"`);
    return rows;
  }

  function tableOf(id: string): string {
    return id.slice(0, id.indexOf(":"));
  }

  function checkRow(name: string, row: Row): void {
    const { _id, _creationTime, ...fields } = row;
    const { validator } = options.schema.tables[name]!;
    check((validator as { json: ValidatorJson }).json, fields, name);
  }

  const db = {
    async get(id: string) {
      if (typeof id !== "string" || !id.includes(":")) return null;
      return clone(tables.get(tableOf(id))?.get(id) ?? null);
    },
    async insert(name: string, value: Record<string, unknown>) {
      const id = `${name}:${++lastId}`;
      lastCreationTime = Math.max(Date.now(), lastCreationTime + 1);
      const row = { ...wire(value), _id: id, _creationTime: lastCreationTime } as Row;
      checkRow(name, row);
      table(name).set(id, row);
      return id;
    },
    async patch(id: string, value: Record<string, unknown>) {
      const rows = table(tableOf(id));
      const current = rows.get(id);
      if (!current) throw new Error(`Patch of missing document ${id}`);
      const next: Row = { ...current };
      for (const [key, field] of Object.entries(value)) {
        if (field === undefined) delete next[key];
        else next[key] = wire(field);
      }
      checkRow(tableOf(id), next);
      rows.set(id, next);
    },
    async replace(id: string, value: Record<string, unknown>) {
      const rows = table(tableOf(id));
      const current = rows.get(id);
      if (!current) throw new Error(`Replace of missing document ${id}`);
      const next = { ...wire(value), _id: id, _creationTime: current._creationTime } as Row;
      checkRow(tableOf(id), next);
      rows.set(id, next);
    },
    async delete(id: string) {
      table(tableOf(id)).delete(id);
    },
    query(name: string) {
      const indexes = options.schema.tables[name]![" indexes"]();
      return new FakeQuery([...table(name).values()], (indexName) => {
        if (indexName === "by_creation_time") return [];
        const index = indexes.find((entry) => entry.indexDescriptor === indexName);
        if (!index) throw new Error(`Unknown index ${name}.${indexName}`);
        return index.fields;
      });
    },
  };

  const auth = { getUserIdentity: async () => clone(identity) };
  const mutationCtx = {
    db,
    auth,
    scheduler: { runAfter: async () => undefined, runAt: async () => undefined },
  };
  const readOnly = () => {
    throw new Error("A query cannot write to the database");
  };
  const queryCtx = {
    db: { get: db.get, query: db.query, insert: readOnly, patch: readOnly, replace: readOnly, delete: readOnly },
    auth,
  };

  async function run(
    kind: "query" | "mutation",
    reference: unknown,
    args: Record<string, unknown> = {},
  ): Promise<unknown> {
    const name = options.functionName(reference as never);
    const [path, exportName = "default"] = name.split(":");
    const fn = options.modules[path!]?.[exportName] as RegisteredFunction | undefined;
    if (!fn?._handler) throw new Error(`Unknown function ${name}`);
    if (kind === "query" ? !fn.isQuery : !fn.isMutation) {
      throw new Error(`${name} is not a ${kind}`);
    }
    const sent = wire(args) as Record<string, unknown>;
    check(JSON.parse(fn.exportArgs()) as ValidatorJson, sent, `${name} args`);
    if (kind === "query") {
      const result = await fn._handler(queryCtx, sent);
      return result === undefined ? null : wire(result);
    }
    // A mutation is one transaction: if it throws, its writes are undone.
    const before = new Map([...tables].map(([key, rows]) => [key, new Map(rows)]));
    try {
      const result = await fn._handler(mutationCtx, sent);
      return result === undefined ? null : wire(result);
    } catch (error) {
      for (const [key, rows] of before) tables.set(key, rows);
      throw error;
    }
  }

  // One call at a time, in the order they were made, as Convex runs
  // transactions: a handler awaiting the database never sees another call's
  // half-done writes, and a rollback never undoes another call's commit.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (call: () => Promise<unknown>): Promise<unknown> => {
    const result = queue.then(call);
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    client: {
      query: (reference, args) => enqueue(() => run("query", reference, args)),
      mutation: (reference, args) => enqueue(() => run("mutation", reference, args)),
    },
    rows: (name) => [...table(name).values()].map((row) => clone(row)),
    row: (id) => clone(tables.get(tableOf(id))?.get(id)),
    setIdentity: (next) => {
      identity = next;
    },
  };
}

/** A value as it crosses the wire: JSON, with `undefined` fields dropped. */
function wire<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function clone<T>(value: T): T {
  return value === undefined || value === null ? value : structuredClone(value);
}

/** Throws when `value` does not satisfy `validator`, naming the path that failed. */
function check(validator: ValidatorJson, value: unknown, path: string): void {
  const fail = (expected: string) => {
    throw new Error(`${path}: expected ${expected}, got ${JSON.stringify(value)}`);
  };
  switch (validator.type) {
    case "any":
      return;
    case "null":
      if (value !== null) fail("null");
      return;
    case "string":
      if (typeof value !== "string") fail("a string");
      return;
    case "number":
      if (typeof value !== "number") fail("a number");
      return;
    case "boolean":
      if (typeof value !== "boolean") fail("a boolean");
      return;
    case "id":
      if (typeof value !== "string" || !value.startsWith(`${validator.tableName}:`)) {
        fail(`an id of ${validator.tableName}`);
      }
      return;
    case "literal":
      if (value !== validator.value) fail(JSON.stringify(validator.value));
      return;
    case "array":
      if (!Array.isArray(value)) fail("an array");
      (value as unknown[]).forEach((item, index) =>
        check(validator.value as ValidatorJson, item, `${path}[${index}]`),
      );
      return;
    case "union": {
      const members = validator.value as ValidatorJson[];
      const matches = members.some((member) => {
        try {
          check(member, value, path);
          return true;
        } catch {
          return false;
        }
      });
      if (!matches) fail(`one of ${JSON.stringify(members)}`);
      return;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        fail("an object");
      }
      const fields = validator.value as Record<string, FieldJson>;
      const object = value as Record<string, unknown>;
      for (const key of Object.keys(object)) {
        if (!(key in fields)) {
          throw new Error(`${path}: unexpected field "${key}"`);
        }
      }
      for (const [key, field] of Object.entries(fields)) {
        if (object[key] === undefined) {
          if (!field.optional) throw new Error(`${path}: missing field "${key}"`);
        } else {
          check(field.fieldType, object[key], `${path}.${key}`);
        }
      }
      return;
    }
    default:
      // int64, bytes, record: none of the apps' validators use them yet.
      return;
  }
}

/** Convex's order across types: undefined < null < number < boolean < string. */
function rank(value: unknown): number {
  if (value === undefined) return 0;
  if (value === null) return 1;
  if (typeof value === "number" || typeof value === "bigint") return 2;
  if (typeof value === "boolean") return 3;
  if (typeof value === "string") return 4;
  return 5;
}

function compare(a: unknown, b: unknown): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return 0;
}

/** A field of a row by its path, as an index names it: `payment.method`. */
function at(row: Row, path: string): unknown {
  let current: unknown = row;
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

type Expression = (row: Row) => unknown;

/** What `filter` hands its callback: Convex's expression builder, as far as the apps use it. */
const filterBuilder = {
  field: (name: string): Expression => (row) => row[name],
  eq: (a: unknown, b: unknown): Expression => (row) => compare(value(a, row), value(b, row)) === 0,
  neq: (a: unknown, b: unknown): Expression => (row) => compare(value(a, row), value(b, row)) !== 0,
  and: (...terms: unknown[]): Expression => (row) => terms.every((term) => value(term, row)),
  or: (...terms: unknown[]): Expression => (row) => terms.some((term) => value(term, row)),
  not: (term: unknown): Expression => (row) => !value(term, row),
};

function value(term: unknown, row: Row): unknown {
  return typeof term === "function" ? (term as Expression)(row) : term;
}

class FakeQuery {
  private order_: "asc" | "desc" = "asc";
  private fields: string[] = [];
  private predicates: ((row: Row) => boolean)[] = [];

  constructor(
    private readonly source: Row[],
    private readonly indexFields: (index: string) => string[],
  ) {}

  withIndex(index: string, range?: (q: unknown) => unknown): this {
    this.fields = this.indexFields(index);
    const bounds: ((row: Row) => boolean)[] = [];
    const builder = {
      eq: (field: string, bound: unknown) => {
        bounds.push((row) => compare(at(row, field), bound) === 0);
        return builder;
      },
      gt: (field: string, bound: unknown) => {
        bounds.push((row) => compare(at(row, field), bound) > 0);
        return builder;
      },
      gte: (field: string, bound: unknown) => {
        bounds.push((row) => compare(at(row, field), bound) >= 0);
        return builder;
      },
      lt: (field: string, bound: unknown) => {
        bounds.push((row) => compare(at(row, field), bound) < 0);
        return builder;
      },
      lte: (field: string, bound: unknown) => {
        bounds.push((row) => compare(at(row, field), bound) <= 0);
        return builder;
      },
    };
    range?.(builder);
    this.predicates.push(...bounds);
    return this;
  }

  order(order: "asc" | "desc"): this {
    this.order_ = order;
    return this;
  }

  filter(predicate: (q: typeof filterBuilder) => unknown): this {
    const expression = predicate(filterBuilder);
    this.predicates.push((row) => Boolean(value(expression, row)));
    return this;
  }

  private results(): Row[] {
    const keys = [...this.fields, "_creationTime"];
    const rows = this.source
      .filter((row) => this.predicates.every((predicate) => predicate(row)))
      .sort((a, b) => {
        for (const key of keys) {
          const byKey = compare(at(a, key), at(b, key));
          if (byKey !== 0) return byKey;
        }
        return 0;
      });
    if (this.order_ === "desc") rows.reverse();
    return rows.map((row) => clone(row));
  }

  async collect(): Promise<Row[]> {
    return this.results();
  }

  async take(count: number): Promise<Row[]> {
    return this.results().slice(0, count);
  }

  async first(): Promise<Row | null> {
    return this.results()[0] ?? null;
  }

  async unique(): Promise<Row | null> {
    const rows = this.results();
    if (rows.length > 1) throw new Error("unique() found more than one document");
    return rows[0] ?? null;
  }
}
