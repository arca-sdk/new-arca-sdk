import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CatalogCopy,
  type CatalogEntry,
  type CatalogSnapshot,
  type CatalogSource,
} from "./catalog-index.ts";
import type { Id } from "../../convex/_generated/dataModel";

function entry(n: number): CatalogEntry {
  return {
    _id: `p${n}` as Id<"products">,
    barcode: String(7_790_000 + n),
    name: `Producto ${n}`,
    unitPriceCents: 100 * n,
  };
}

function catalogOf(size: number): CatalogEntry[] {
  return Array.from({ length: size }, (_, n) => entry(n));
}

interface PageArgs {
  paginationOpts: { numItems: number; cursor: string | null };
}

/**
 * searchEntries over `catalog`, read at call time (so a test can change it
 * between pages); `gate` holds every page until the test lets it through.
 */
function fakeSource(
  catalog: () => CatalogEntry[],
  gate: () => Promise<void> = () => Promise.resolve(),
) {
  const query = vi.fn(async (_query: unknown, args: PageArgs) => {
    await gate();
    const { numItems, cursor } = args.paginationOpts;
    const start = cursor === null ? 0 : Number(cursor);
    const rows = catalog();
    const end = Math.min(start + numItems, rows.length);
    return {
      page: rows.slice(start, end),
      isDone: end === rows.length,
      continueCursor: String(end),
    };
  });
  return { query, source: { query } as unknown as CatalogSource };
}

/** The first snapshot of `copy` that holds `version`. */
function loaded(copy: CatalogCopy, version: number): Promise<CatalogSnapshot> {
  return new Promise((resolve) => {
    const unsubscribe = copy.subscribe(() => {
      const snapshot = copy.getSnapshot();
      if (snapshot.version !== version) return;
      unsubscribe();
      resolve(snapshot);
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("CatalogCopy", () => {
  it("loads every page into the barcode map and the name index", async () => {
    const { query, source } = fakeSource(() => catalogOf(4500));
    const copy = new CatalogCopy(source, "org");
    const done = loaded(copy, 1);
    copy.request(1);
    const snapshot = await done;
    expect(query).toHaveBeenCalledTimes(3);
    expect(snapshot.products?.size).toBe(4500);
    expect(snapshot.products?.get("7794499")?.name).toBe("Producto 4499");
    expect(snapshot.index?.search("producto 4499")[0]?.barcode).toBe("7794499");
  });

  it("does not load again for the version it already holds", async () => {
    const { query, source } = fakeSource(() => catalogOf(10));
    const copy = new CatalogCopy(source, "org");
    const first = loaded(copy, 1);
    copy.request(1);
    await first;
    copy.request(1);
    await Promise.resolve();
    expect(query).toHaveBeenCalledTimes(1);

    const second = loaded(copy, 2);
    copy.request(2);
    await second;
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("gives up a load when a newer version is requested", async () => {
    let rows = catalogOf(3000);
    let release: () => void = () => {};
    const { query, source } = fakeSource(
      () => rows,
      () => new Promise((resolve) => (release = resolve)),
    );
    const copy = new CatalogCopy(source, "org");
    const done = loaded(copy, 2);
    copy.request(1);
    rows = catalogOf(3001);
    copy.request(2);
    // The first page of version 1 arrives stale and is dropped.
    release();
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    release();
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    release();
    const snapshot = await done;
    expect(snapshot.products?.size).toBe(3001);
  });

  it("retries a failed load with backoff and clears the error", async () => {
    vi.useFakeTimers();
    let failures = 1;
    const { query } = fakeSource(() => catalogOf(5));
    const source = {
      query: async (...args: Parameters<typeof query>) => {
        if (failures-- > 0) throw new Error("Failed to fetch");
        return await query(...args);
      },
    } as unknown as CatalogSource;
    const copy = new CatalogCopy(source, "org");
    const done = loaded(copy, 1);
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
    let failures = 1;
    const { query } = fakeSource(() => catalogOf(5));
    const source = {
      query: async (...args: Parameters<typeof query>) => {
        if (failures-- > 0) throw new Error("Failed to fetch");
        return await query(...args);
      },
    } as unknown as CatalogSource;
    const copy = new CatalogCopy(source, "org");
    copy.request(1);
    await vi.waitFor(() =>
      expect(copy.getSnapshot().error).toBe("Failed to fetch"),
    );
    const done = loaded(copy, 2);
    copy.request(2);
    const snapshot = await done;
    expect(snapshot.products?.size).toBe(5);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("loads at once a version requested while a failing load was pending", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    let release: () => void = () => {};
    let failures = 1;
    const { query } = fakeSource(
      () => catalogOf(5),
      () => new Promise((resolve) => (release = resolve)),
    );
    const source = {
      query: async (...args: Parameters<typeof query>) => {
        const page = await query(...args);
        if (failures-- > 0) throw new Error("Failed to fetch");
        return page;
      },
    } as unknown as CatalogSource;
    const copy = new CatalogCopy(source, "org");
    copy.request(1);
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    const done = loaded(copy, 2);
    copy.request(2);
    // The load of version 1 fails only now, with version 2 already wanted.
    release();
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    release();
    const snapshot = await done;
    expect(snapshot.products?.size).toBe(5);
    expect(snapshot.error).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("stops loading once disposed", async () => {
    let release: () => void = () => {};
    const { query, source } = fakeSource(
      () => catalogOf(3000),
      () => new Promise((resolve) => (release = resolve)),
    );
    const copy = new CatalogCopy(source, "org");
    copy.request(1);
    copy.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query).toHaveBeenCalledTimes(1);
    expect(copy.getSnapshot().version).toBeUndefined();
  });
});
