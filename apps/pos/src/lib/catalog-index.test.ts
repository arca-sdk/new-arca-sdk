import { afterEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  CatalogCopy,
  type CatalogEntry,
  type CatalogSnapshot,
  type CatalogSource,
} from "./catalog-index.ts";
import type { Id } from "../../convex/_generated/dataModel";

function entry(n: number, name = `Producto ${n}`): CatalogEntry {
  return {
    _id: `p${n}` as Id<"products">,
    barcode: String(7_790_000 + n),
    name,
    unitPriceCents: 100 * n,
  };
}

interface PageArgs {
  since?: number;
  paginationOpts: { numItems: number; cursor: string | null };
}

/**
 * The server side of the copy: products stamped with the catalog version
 * of their last change, as products.searchEntries and
 * products.catalogChanges serve them. `gate` holds every page until the
 * test lets it through; the next `failures` pages fail like a dropped link.
 */
class FakeCatalog {
  version = 0;
  private readonly rows = new Map<
    string,
    { entry: CatalogEntry; stamp: number; removed: boolean }
  >();
  gate: () => Promise<void> = () => Promise.resolve();
  failures = 0;
  readonly calls: string[] = [];
  readonly source: CatalogSource = {
    query: (async (fn: FunctionReference<"query">, args: PageArgs) => {
      const name = getFunctionName(fn);
      this.calls.push(name);
      await this.gate();
      if (this.failures > 0) {
        this.failures -= 1;
        throw new Error("Failed to fetch");
      }
      return name === "products:searchEntries"
        ? this.page([...this.rows.values()].filter((row) => !row.removed), args)
        : this.page(
            [...this.rows.values()]
              .filter((row) => row.stamp > args.since!)
              .sort((a, b) => a.stamp - b.stamp),
            args,
          );
    }) as unknown as CatalogSource["query"],
  };

  /** One catalog edit: a new version stamped on every product it wrote. */
  edit(...entries: CatalogEntry[]): void {
    this.version += 1;
    for (const entry of entries) {
      this.rows.set(entry._id, { entry, stamp: this.version, removed: false });
    }
  }

  remove(id: string): void {
    this.version += 1;
    const row = this.rows.get(id)!;
    this.rows.set(id, { ...row, stamp: this.version, removed: true });
  }

  private page(
    rows: { entry: CatalogEntry; removed: boolean }[],
    args: PageArgs,
  ) {
    const { numItems, cursor } = args.paginationOpts;
    const start = cursor === null ? 0 : Number(cursor);
    const end = Math.min(start + numItems, rows.length);
    return {
      page: rows
        .slice(start, end)
        .map((row) =>
          row.removed ? { _id: row.entry._id, removed: true } : row.entry,
        ),
      isDone: end === rows.length,
      continueCursor: String(end),
      version: this.version,
    };
  }
}

function catalogOf(size: number): FakeCatalog {
  const catalog = new FakeCatalog();
  catalog.edit(...Array.from({ length: size }, (_, n) => entry(n)));
  return catalog;
}

/** The first snapshot of `copy` that holds `version`. */
function synced(copy: CatalogCopy, version: number): Promise<CatalogSnapshot> {
  return new Promise((resolve) => {
    const unsubscribe = copy.subscribe(() => {
      const snapshot = copy.getSnapshot();
      if (snapshot.version !== version) return;
      unsubscribe();
      resolve(snapshot);
    });
  });
}

async function syncTo(copy: CatalogCopy, version: number) {
  const done = synced(copy, version);
  copy.request(version);
  return await done;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("CatalogCopy", () => {
  it("loads every page into the barcode map and the name index", async () => {
    const catalog = catalogOf(4500);
    const copy = new CatalogCopy(catalog.source, "org");
    const snapshot = await syncTo(copy, 1);
    expect(catalog.calls).toEqual(Array(3).fill("products:searchEntries"));
    expect(snapshot.products?.size).toBe(4500);
    expect(snapshot.products?.get("7794499")?.name).toBe("Producto 4499");
    expect(snapshot.index?.search("producto 4499")[0]?.barcode).toBe("7794499");
  });

  it("then fetches only what changed: edits, new products and removals", async () => {
    const catalog = catalogOf(4500);
    const copy = new CatalogCopy(catalog.source, "org");
    await syncTo(copy, 1);
    catalog.edit(entry(7, "Yerba mate 1kg"), entry(4500));
    catalog.remove("p8");
    catalog.calls.length = 0;

    const snapshot = await syncTo(copy, 3);
    expect(catalog.calls).toEqual(["products:catalogChanges"]);
    expect(snapshot.products?.size).toBe(4500);
    expect(snapshot.products?.get("7790007")?.name).toBe("Yerba mate 1kg");
    expect(snapshot.products?.has("7794500")).toBe(true);
    expect(snapshot.products?.has("7790008")).toBe(false);
    expect(snapshot.index?.search("yerba")[0]?.barcode).toBe("7790007");
  });

  it("does not fetch for the version it already holds", async () => {
    const catalog = catalogOf(10);
    const copy = new CatalogCopy(catalog.source, "org");
    await syncTo(copy, 1);
    copy.request(1);
    await Promise.resolve();
    expect(catalog.calls).toHaveLength(1);
  });

  it("checks an older version with the server instead of reloading", async () => {
    const catalog = catalogOf(10);
    catalog.edit(entry(3, "Leche entera 1L"));
    const copy = new CatalogCopy(catalog.source, "org");
    const before = await syncTo(copy, 2);
    // A subscription that has not caught up with the copy yet.
    copy.request(1);
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(catalog.calls[1]).toBe("products:catalogChanges");
    expect(copy.getSnapshot().version).toBe(2);
    expect(copy.getSnapshot().index).toBe(before.index);
  });

  it("keeps the same index when nothing it holds changed", async () => {
    const catalog = catalogOf(10);
    const copy = new CatalogCopy(catalog.source, "org");
    const before = await syncTo(copy, 1);
    catalog.version += 1;
    const after = await syncTo(copy, 2);
    expect(after.index).toBe(before.index);
    expect(after.products).toBe(before.products);
  });

  it("finishes a load that a new version interrupts, then fetches the change", async () => {
    const catalog = catalogOf(3000);
    const copy = new CatalogCopy(catalog.source, "org");
    let release: () => void = () => {};
    catalog.gate = () => new Promise((resolve) => (release = resolve));
    const done = synced(copy, 2);
    copy.request(1);
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(1));
    release();
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(2));
    // Edited after the first page, which already holds the product, was read.
    catalog.edit(entry(5, "Queso cremoso x kg"));
    copy.request(2);
    release();
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(3));
    release();
    const snapshot = await done;
    expect(catalog.calls).toEqual([
      "products:searchEntries",
      "products:searchEntries",
      "products:catalogChanges",
    ]);
    expect(snapshot.products?.get("7790005")?.name).toBe("Queso cremoso x kg");
  });

  it("loads everything again when the server's counter went back", async () => {
    const catalog = catalogOf(10);
    catalog.edit(entry(20));
    catalog.edit(entry(21));
    const copy = new CatalogCopy(catalog.source, "org");
    await syncTo(copy, 3);
    // The same deployment, restored from a backup taken at version 1.
    const restored = catalogOf(4);
    catalog.source.query = restored.source.query;
    const snapshot = await syncTo(copy, 1);
    expect(restored.calls).toEqual([
      "products:catalogChanges",
      "products:searchEntries",
    ]);
    expect(snapshot.products?.size).toBe(4);
    expect(snapshot.products?.has("7790020")).toBe(false);
  });

  it("retries a failed fetch with backoff and clears the error", async () => {
    vi.useFakeTimers();
    const catalog = catalogOf(5);
    catalog.failures = 1;
    const copy = new CatalogCopy(catalog.source, "org");
    const done = synced(copy, 1);
    copy.request(1);
    await vi.waitFor(() =>
      expect(copy.getSnapshot().error).toBe("Failed to fetch"),
    );
    await vi.advanceTimersByTimeAsync(2000);
    const snapshot = await done;
    expect(snapshot.products?.size).toBe(5);
    expect(snapshot.error).toBeUndefined();
  });

  it("retries at once when a new version arrives during the backoff", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const catalog = catalogOf(5);
    catalog.failures = 1;
    const copy = new CatalogCopy(catalog.source, "org");
    copy.request(1);
    await vi.waitFor(() =>
      expect(copy.getSnapshot().error).toBe("Failed to fetch"),
    );
    catalog.edit(entry(5));
    const snapshot = await syncTo(copy, 2);
    expect(snapshot.products?.size).toBe(6);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("loads at once a version requested while a failing load was pending", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const catalog = catalogOf(5);
    let release: () => void = () => {};
    catalog.gate = () => new Promise((resolve) => (release = resolve));
    catalog.failures = 1;
    const copy = new CatalogCopy(catalog.source, "org");
    copy.request(1);
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(1));
    catalog.edit(entry(5));
    const done = synced(copy, 2);
    copy.request(2);
    // The load of version 1 fails only now, with version 2 already wanted.
    release();
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(2));
    release();
    const snapshot = await done;
    expect(snapshot.products?.size).toBe(6);
    expect(snapshot.error).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("stops loading once disposed", async () => {
    const catalog = catalogOf(3000);
    let release: () => void = () => {};
    catalog.gate = () => new Promise((resolve) => (release = resolve));
    const copy = new CatalogCopy(catalog.source, "org");
    copy.request(1);
    copy.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(catalog.calls).toHaveLength(1);
    expect(copy.getSnapshot().version).toBeUndefined();
  });
});
