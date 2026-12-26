import { afterEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  CatalogCopy,
  productSearchHits,
  type CatalogEntry,
  type CatalogSnapshot,
  type CatalogSource,
} from "./catalog-index.ts";
import { gs1CheckDigit } from "./barcodes.ts";
import type { CatalogStore, StoredCatalog } from "./catalog-storage.ts";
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

interface FakeRow {
  entry: CatalogEntry;
  /** The catalog version of the row's last change. */
  stamp: number;
  removed: boolean;
  /** Creation order, as `_creationTime` orders the by_org index. */
  seq: number;
}

type IndexKey = [number, number];

function compareKeys(a: IndexKey, b: IndexKey): number {
  return a[0] - b[0] || a[1] - b[1];
}

/**
 * The server side of the copy: products stamped with the catalog version
 * of their last change, as products.searchEntries and
 * products.catalogChanges serve them. Like Convex's, a cursor is the index
 * key of the last row read, so a row that moves ahead in the index while
 * the pages are read comes again in a later page and none is skipped.
 * `gate` holds every page until the test lets it through; the next
 * `failures` pages fail like a dropped link.
 */
class FakeCatalog {
  version = 0;
  /** The id of the version counter's row; a database reset makes a new one. */
  counter: string | null = "c1";
  private readonly rows = new Map<string, FakeRow>();
  private nextSeq = 0;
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
      const rows = [...this.rows.values()];
      return name === "products:searchEntries"
        ? this.page(
            rows.filter((row) => !row.removed),
            (row) => [row.seq, 0],
            args,
          )
        : this.page(
            rows.filter((row) => row.stamp > args.since!),
            (row) => [row.stamp, row.seq],
            args,
          );
    }) as unknown as CatalogSource["query"],
  };

  /** One catalog edit: a new version stamped on every product it wrote. */
  edit(...entries: CatalogEntry[]): void {
    this.version += 1;
    for (const entry of entries) {
      const seq = this.rows.get(entry._id)?.seq ?? this.nextSeq++;
      this.rows.set(entry._id, {
        entry,
        stamp: this.version,
        removed: false,
        seq,
      });
    }
  }

  /** A database reset: a new counter, and only `entries` in the catalog. */
  reset(counter: string, ...entries: CatalogEntry[]): void {
    this.rows.clear();
    this.counter = counter;
    this.version = 0;
    this.edit(...entries);
  }

  remove(id: string): void {
    this.version += 1;
    const row = this.rows.get(id)!;
    this.rows.set(id, { ...row, stamp: this.version, removed: true });
  }

  /** The rows after `cursor` in `key` order, `numItems` at most. */
  private page(
    rows: FakeRow[],
    key: (row: FakeRow) => IndexKey,
    args: PageArgs,
  ) {
    const { numItems, cursor } = args.paginationOpts;
    const after = cursor === null ? null : (JSON.parse(cursor) as IndexKey);
    const ahead = rows
      .map((row) => ({ row, key: key(row) }))
      .filter((keyed) => after === null || compareKeys(keyed.key, after) > 0)
      .sort((a, b) => compareKeys(a.key, b.key));
    const taken = ahead.slice(0, numItems);
    return {
      page: taken.map(({ row }) =>
        row.removed ? { _id: row.entry._id, removed: true } : row.entry,
      ),
      isDone: ahead.length <= numItems,
      continueCursor: JSON.stringify(taken.at(-1)?.key ?? after),
      version: this.version,
      counter: this.counter,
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

/** A browser's IndexedDB in memory; `broken` makes it refuse everything. */
class MemoryStore implements CatalogStore {
  readonly writes: StoredCatalog[] = [];
  constructor(
    private kept?: StoredCatalog,
    private readonly broken = false,
  ) {}

  async read() {
    if (this.broken) throw new Error("QuotaExceededError");
    return this.kept;
  }

  async write(catalog: StoredCatalog) {
    if (this.broken) throw new Error("QuotaExceededError");
    this.kept = catalog;
    this.writes.push(catalog);
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("productSearchHits", () => {
  it("allows a typed prefix but never offers it as a scanned match", async () => {
    const catalog = new FakeCatalog();
    const product = { ...entry(1), barcode: "12345" };
    catalog.edit(product);
    const copy = await syncTo(new CatalogCopy(catalog.source, "org"), 1);
    expect(productSearchHits(copy, { text: "1234", scanned: false }).hits).toEqual([product]);
    expect(productSearchHits(copy, { text: "1234", scanned: true }).hits).toEqual([]);
    expect(productSearchHits(copy, { text: "00012345", scanned: true }).hits).toEqual([product]);
  });

  it("previews the label price and keeps the full code for confirmation", async () => {
    const catalog = new FakeCatalog();
    const product = { ...entry(2), barcode: "210232", unitPriceCents: 0 };
    catalog.edit(product);
    const copy = await syncTo(new CatalogCopy(catalog.source, "org"), 1);
    const templates = [{ template: "210PPPIIII00", amountDecimals: 0, quantityDecimals: 0 }];
    const label = "210232345000" + gs1CheckDigit("210232345000");
    const query = { text: label, scanned: true };
    expect(productSearchHits(copy, query, templates).hits).toMatchObject([
      { _id: product._id, barcode: label, unitPriceCents: 345_000 },
    ]);
    const invalid = { text: "210232000000" + gs1CheckDigit("210232000000"), scanned: true };
    expect(productSearchHits(copy, invalid, templates)).toMatchObject({
      hits: [],
      error: expect.stringContaining("no tiene un importe válido"),
    });
  });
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

  it("binds barcode and scored hits to each snapshot's prices and promotions", async () => {
    const catalog = catalogOf(3);
    const copy = new CatalogCopy(catalog.source, "org");
    const first = await syncTo(copy, 1);
    const original = entry(1);
    const score = first.index!.searchWithScores(original.name, 1)[0]!.score;

    for (const price of [275, 500, 695]) {
      const updated = {
        ...original,
        unitPriceCents: price,
        promotionId: `promo-${price}` as Id<"promotions">,
        globalDiscountApplies: false,
      };
      catalog.edit(updated);
      const next = await syncTo(copy, catalog.version);
      expect(next.products!.get(original.barcode)).toEqual(updated);
      expect(next.index!.search(original.barcode, 1)).toEqual([updated]);
      expect(next.index!.searchWithScores(original.name, 1)).toEqual([
        { item: updated, score },
      ]);
    }
    expect(first.index!.search(original.barcode)).toEqual([original]);
    expect(first.products!.get(original.barcode)).toEqual(original);
  });

  it("reindexes changed codes and positions after a removal", async () => {
    const catalog = catalogOf(3);
    const copy = new CatalogCopy(catalog.source, "org");
    await syncTo(copy, 1);
    const changed = { ...entry(1), barcode: "11223344" };
    catalog.edit(changed);
    const recoded = await syncTo(copy, catalog.version);
    expect(recoded.index!.search(entry(1).barcode)).toEqual([]);
    expect(recoded.index!.search(changed.barcode)).toEqual([changed]);
    catalog.remove("p0");
    const smaller = await syncTo(copy, catalog.version);
    expect(smaller.index!.searchWithScores(changed.barcode)[0]!.item).toEqual(changed);
    expect(smaller.index!.search(entry(2).barcode)).toEqual([entry(2)]);
    expect(smaller.index!.search(entry(0).barcode)).toEqual([]);
  });

  it("fetches changes that span pages, with edits between them", async () => {
    const catalog = catalogOf(4500);
    const copy = new CatalogCopy(catalog.source, "org");
    await syncTo(copy, 1);
    // An import batch that renames 2500 products: two pages of changes.
    catalog.edit(
      ...Array.from({ length: 2500 }, (_, n) => entry(n, `Renombrado ${n}`)),
    );
    let release: () => void = () => {};
    catalog.gate = () => new Promise((resolve) => (release = resolve));
    catalog.calls.length = 0;
    const done = synced(copy, 4);
    copy.request(2);
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(1));
    release();
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(2));
    // Between the two pages: a product the first page brought is edited
    // again, and one the second page is about to bring is removed.
    catalog.edit(entry(10, "Yerba mate 1kg"));
    catalog.remove("p2400");
    catalog.gate = () => Promise.resolve();
    copy.request(4);
    release();
    const snapshot = await done;
    expect(catalog.calls).toEqual(Array(3).fill("products:catalogChanges"));
    expect(snapshot.products?.size).toBe(4499);
    expect(snapshot.products?.get("7790010")?.name).toBe("Yerba mate 1kg");
    expect(snapshot.products?.has("7792400")).toBe(false);
    const stale = Array.from({ length: 2500 }, (_, n) => n).filter(
      (n) =>
        n !== 10 &&
        n !== 2400 &&
        snapshot.products?.get(String(7_790_000 + n))?.name !==
          `Renombrado ${n}`,
    );
    expect(stale).toEqual([]);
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
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(1));
    copy.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(catalog.calls).toHaveLength(1);
    expect(copy.getSnapshot().version).toBeUndefined();
  });
});

describe("CatalogCopy kept in the browser", () => {
  it("opens with the kept copy and fetches only what changed since", async () => {
    const catalog = catalogOf(10);
    const store = new MemoryStore({
      version: 1,
      counter: "c1",
      entries: Array.from({ length: 10 }, (_, n) => entry(n)),
    });
    catalog.edit(entry(4, "Arroz largo fino 1kg"));
    const copy = new CatalogCopy(catalog.source, "org", store);
    const kept = await synced(copy, 1);
    expect(kept.products?.size).toBe(10);
    expect(catalog.calls).toEqual([]);

    const snapshot = await syncTo(copy, 2);
    expect(catalog.calls).toEqual(["products:catalogChanges"]);
    expect(snapshot.products?.get("7790004")?.name).toBe("Arroz largo fino 1kg");
    expect(store.writes.map((write) => write.version)).toEqual([2]);
  });

  it("checks the kept copy with the server even at the same version", async () => {
    const catalog = catalogOf(10);
    const store = new MemoryStore({
      version: 1,
      counter: "c1",
      entries: Array.from({ length: 10 }, (_, n) => entry(n)),
    });
    const copy = new CatalogCopy(catalog.source, "org", store);
    const kept = await synced(copy, 1);
    copy.request(1);
    await vi.waitFor(() =>
      expect(catalog.calls).toEqual(["products:catalogChanges"]),
    );
    // Once confirmed, the same version asks nothing more.
    await new Promise((resolve) => setTimeout(resolve, 0));
    copy.request(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(catalog.calls).toHaveLength(1);
    expect(copy.getSnapshot().index).toBe(kept.index);
  });

  it("loads everything when a reset counter is back at the kept version", async () => {
    const catalog = catalogOf(3);
    catalog.counter = "c2";
    const store = new MemoryStore({
      version: 1,
      counter: "c1",
      entries: [entry(90), entry(91)],
    });
    const copy = new CatalogCopy(catalog.source, "org", store);
    await synced(copy, 1);
    copy.request(1);
    await vi.waitFor(() =>
      expect(copy.getSnapshot().products?.has("7790090")).toBe(false),
    );
    expect(catalog.calls).toEqual([
      "products:catalogChanges",
      "products:searchEntries",
    ]);
    expect(copy.getSnapshot().products?.size).toBe(3);
  });

  it("starts a download over when the database is reset between pages", async () => {
    const catalog = catalogOf(3000);
    let release: () => void = () => {};
    catalog.gate = () => new Promise((resolve) => (release = resolve));
    const store = new MemoryStore();
    const copy = new CatalogCopy(catalog.source, "org", store);
    const done = synced(copy, 1);
    copy.request(1);
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(1));
    release();
    await vi.waitFor(() => expect(catalog.calls).toHaveLength(2));
    // Reset before the second page is read, and back at version 1.
    catalog.reset(
      "c2",
      ...Array.from({ length: 2500 }, (_, n) => entry(5000 + n)),
    );
    catalog.gate = () => Promise.resolve();
    release();
    const snapshot = await done;
    expect(catalog.calls).toHaveLength(4);
    expect(snapshot.products?.size).toBe(2500);
    expect(snapshot.products?.has("7790000")).toBe(false);
    await vi.waitFor(() => expect(store.writes[0]?.counter).toBe("c2"));
  });

  it("keeps the copy after the first load and after every change", async () => {
    const catalog = catalogOf(10);
    const store = new MemoryStore();
    const copy = new CatalogCopy(catalog.source, "org", store);
    await syncTo(copy, 1);
    catalog.remove("p3");
    await syncTo(copy, 2);
    await vi.waitFor(() => expect(store.writes).toHaveLength(2));
    const [first, second] = store.writes;
    expect(first).toMatchObject({ version: 1, counter: "c1" });
    expect(first?.entries).toHaveLength(10);
    expect(second?.version).toBe(2);
    expect(second?.entries.map((kept) => kept._id)).not.toContain("p3");
  });

  it("loads everything when the kept copy counts from another counter", async () => {
    // A database reset since the copy was kept: its ids are all gone.
    const catalog = catalogOf(3);
    catalog.counter = "c2";
    catalog.edit(entry(40));
    const store = new MemoryStore({
      version: 1,
      counter: "c1",
      entries: [entry(90), entry(91)],
    });
    const copy = new CatalogCopy(catalog.source, "org", store);
    const snapshot = await syncTo(copy, 2);
    expect(catalog.calls).toEqual([
      "products:catalogChanges",
      "products:searchEntries",
    ]);
    expect(snapshot.products?.size).toBe(4);
    expect(snapshot.products?.has("7790090")).toBe(false);
  });

  it("downloads the catalog when the browser never answers the read", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const catalog = catalogOf(10);
      const store: CatalogStore = {
        read: () => new Promise(() => {}),
        write: async () => {},
      };
      const copy = new CatalogCopy(catalog.source, "org", store);
      const done = synced(copy, 1);
      copy.request(1);
      await vi.advanceTimersByTimeAsync(2999);
      expect(catalog.calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      const snapshot = await done;
      expect(snapshot.products?.size).toBe(10);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not keep a copy of a catalog without a version counter", async () => {
    // Products from before the counter existed and never edited since: a
    // reset to an empty database would report the same version and counter.
    const catalog = catalogOf(10);
    catalog.counter = null;
    const store = new MemoryStore();
    const copy = new CatalogCopy(catalog.source, "org", store);
    const snapshot = await syncTo(copy, 1);
    expect(snapshot.products?.size).toBe(10);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.writes).toEqual([]);
  });

  it("downloads the catalog when the kept copy cannot be used", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const catalog = catalogOf(10);
      // A record that went through as a copy but breaks the name index.
      const store = new MemoryStore({
        version: 1,
        counter: "c1",
        entries: [{ _id: "p1", barcode: "1" } as unknown as CatalogEntry],
      });
      const copy = new CatalogCopy(catalog.source, "org", store);
      const snapshot = await syncTo(copy, 1);
      expect(catalog.calls).toEqual(["products:searchEntries"]);
      expect(snapshot.products?.size).toBe(10);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("downloads the catalog when showing the kept copy fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const catalog = catalogOf(10);
      const store = new MemoryStore({
        version: 1,
        counter: "c1",
        entries: [entry(90), entry(91)],
      });
      const copy = new CatalogCopy(catalog.source, "org", store);
      let thrown = false;
      copy.subscribe(() => {
        if (thrown) return;
        thrown = true;
        throw new Error("render failed");
      });
      await vi.waitFor(() => expect(thrown).toBe(true));
      const snapshot = await syncTo(copy, 1);
      expect(catalog.calls).toEqual(["products:searchEntries"]);
      expect(snapshot.products?.size).toBe(10);
      expect(snapshot.products?.has("7790090")).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("works from memory when the browser refuses to keep it", async () => {
    const catalog = catalogOf(10);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const copy = new CatalogCopy(
        catalog.source,
        "org",
        new MemoryStore(undefined, true),
      );
      const snapshot = await syncTo(copy, 1);
      expect(snapshot.products?.size).toBe(10);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    } finally {
      warn.mockRestore();
    }
  });
});
