import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex, type ConvexReactClient } from "convex/react";
import { createSearchIndex, type SearchIndex } from "@arca-sdk/core/search";
import type { ProductDiscount } from "@arca-sdk/core/invoice";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { useDebounced } from "./use-debounced.ts";

/**
 * What the register holds about a product: enough to search it by name, to
 * ring it up from a scan (price and promotion, see `ScannedProduct` in
 * cart.ts and `withPromotion` in promotions.ts) and nothing more.
 */
export interface CatalogEntry {
  _id: Id<"products">;
  barcode: string;
  name: string;
  unitPriceCents: number;
  /** The promotion the product belongs to, if any. */
  promotionId?: Id<"promotions">;
  /** Legacy own discount, until converted (see convex/schema.ts). */
  discount?: ProductDiscount;
  globalDiscountApplies?: boolean;
}

/** A product catalogChanges reports as removed: the copy drops it. */
interface RemovedEntry {
  _id: Id<"products">;
  removed: true;
}

/** A page of searchEntries or catalogChanges. */
interface CatalogPage<Row> {
  page: Row[];
  isDone: boolean;
  continueCursor: string;
  /** The catalog version as the page was read. */
  version: number;
}

/** Products per one-shot page while the index loads. */
const PAGE_SIZE = 2000;
/** An import bumps the version once per batch; fetch once it settles. */
const RELOAD_DELAY_MS = 1000;
/** A failed load is retried with backoff between these bounds. */
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 30_000;

export interface CatalogIndexState {
  /** Undefined until the first load finishes. */
  index: SearchIndex<CatalogEntry> | undefined;
  /**
   * Every product on sale by its exact barcode; undefined until the first
   * load finishes, like `index`. This is what a scan resolves against.
   */
  products: ReadonlyMap<string, CatalogEntry> | undefined;
  /** True while the first load, or the fetch of a catalog change, runs. */
  loading: boolean;
  /** The last load failure while a retry is pending; cleared on success. */
  error: string | undefined;
  count: number;
}

/** The copy as the register reads it; replaced whole on every change. */
export interface CatalogSnapshot {
  /**
   * The catalog version the copy holds every change up to; undefined until
   * the first load.
   */
  version: number | undefined;
  index: SearchIndex<CatalogEntry> | undefined;
  products: ReadonlyMap<string, CatalogEntry> | undefined;
  error: string | undefined;
}

const EMPTY_SNAPSHOT: CatalogSnapshot = {
  version: undefined,
  index: undefined,
  products: undefined,
  error: undefined,
};

/** The part of the Convex client the copy loads through. */
export type CatalogSource = Pick<ConvexReactClient, "query">;

/**
 * One business's copy of the catalog. It lives outside the register
 * component, so leaving the register for a back-office page and coming back
 * finds it loaded. The whole catalog is downloaded once (for 17k products,
 * about 5 MB of database reads); after that, a new catalog version only
 * fetches the products that changed since the version the copy holds (see
 * products.catalogChanges), a few hundred bytes each.
 */
export class CatalogCopy {
  private snapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  /** Every product the copy holds, by id: what catalogChanges patches. */
  private entries = new Map<Id<"products">, CatalogEntry>();
  /** The version the register heard of last. */
  private wanted: number | undefined;
  /** Whether a request came in since the last sync started. */
  private dirty = false;
  private running = false;
  private disposed = false;
  /** Ends the wait before a retry early (see backoff). */
  private wake: (() => void) | undefined;

  constructor(
    private readonly source: CatalogSource,
    readonly orgId: string,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): CatalogSnapshot => this.snapshot;

  /**
   * Brings the copy to `version`. A request that arrives while a sync runs
   * waits for it to finish and then fetches what changed meanwhile, so a
   * burst of edits never throws away a download half done.
   */
  request(version: number): void {
    const changed = version !== this.wanted;
    this.wanted = version;
    if (!this.outdated()) return;
    this.dirty = true;
    if (changed) this.wake?.();
    if (!this.running) void this.run();
  }

  /** Stops loading for good: the session moved to another business. */
  dispose(): void {
    this.disposed = true;
    this.wake?.();
  }

  /**
   * Whether the register heard of a version other than the one the copy
   * holds. A lower one is usually a subscription lagging behind the copy,
   * and the fetch comes back empty; but it may be a counter that went back
   * (see sync), which only the server can tell.
   */
  private outdated(): boolean {
    return this.wanted !== undefined && this.wanted !== this.snapshot.version;
  }

  private async run(): Promise<void> {
    this.running = true;
    // A failed sync (network, session) is retried with backoff until it
    // succeeds, so the register never stays without name search, or with
    // an outdated copy, after a transient failure.
    let attempt = 0;
    while (this.dirty && !this.disposed) {
      this.dirty = false;
      if (!this.outdated()) continue;
      const wanted = this.wanted;
      try {
        await this.sync();
        attempt = 0;
      } catch (cause) {
        console.error("[Índice del catálogo]", cause);
        if (this.disposed) break;
        this.dirty = true;
        if (this.wanted !== wanted) {
          // A newer version came in while this sync was failing: it arrived
          // through the network, so it is fetched at once (see backoff).
          attempt = 0;
          continue;
        }
        this.publish({
          ...this.snapshot,
          error: cause instanceof Error ? cause.message : String(cause),
        });
        const woken = await this.backoff(
          Math.min(RETRY_MIN_MS * 2 ** attempt, RETRY_MAX_MS),
        );
        attempt = woken ? 0 : attempt + 1;
      }
    }
    this.running = false;
  }

  /**
   * Waits `ms` before a retry, or less if a new version is requested
   * meanwhile: that version reached the register through the network, so
   * the link that made the load fail is likely back. Resolves to whether it
   * was cut short.
   */
  private backoff(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const end = (woken: boolean) => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve(woken);
      };
      const timer = setTimeout(() => end(false), ms);
      this.wake = () => end(true);
    });
  }

  /** The whole catalog the first time, what changed since then after. */
  private async sync(): Promise<void> {
    const since = this.snapshot.version;
    if (since === undefined) {
      await this.loadAll();
      return;
    }
    const changes = await this.pages<CatalogEntry | RemovedEntry>((cursor) =>
      this.source.query(api.products.catalogChanges, {
        since,
        paginationOpts: { numItems: PAGE_SIZE, cursor },
      }),
    );
    if (!changes) return;
    if (changes.version < since) {
      // The counter went back (a restored backup, a local reset): the copy
      // cannot tell what changed, so it starts over.
      await this.loadAll();
      return;
    }
    for (const row of changes.rows) {
      if ("removed" in row) this.entries.delete(row._id);
      else this.entries.set(row._id, row);
    }
    if (changes.rows.length === 0) {
      // Nothing the copy holds changed: the index stays the same object, so
      // the register does not reprice the cart for nothing.
      this.publish({
        ...this.snapshot,
        version: changes.version,
        error: undefined,
      });
    } else {
      this.publishEntries(changes.version);
    }
  }

  private async loadAll(): Promise<void> {
    const all = await this.pages<CatalogEntry>((cursor) =>
      this.source.query(api.products.searchEntries, {
        paginationOpts: { numItems: PAGE_SIZE, cursor },
      }),
    );
    if (!all) return;
    this.entries = new Map(all.rows.map((entry) => [entry._id, entry]));
    this.publishEntries(all.version);
  }

  /**
   * Every page of a paginated query and the version of the first page: the
   * copy holds every change up to it once all the pages are applied (see
   * products.searchEntries). Undefined once the copy is disposed.
   */
  private async pages<Row>(
    fetchPage: (cursor: string | null) => Promise<CatalogPage<Row>>,
  ): Promise<{ rows: Row[]; version: number } | undefined> {
    const rows: Row[] = [];
    let version: number | undefined;
    let cursor: string | null = null;
    do {
      const page: CatalogPage<Row> = await fetchPage(cursor);
      if (this.disposed) return undefined;
      version ??= page.version;
      rows.push(...page.page);
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor !== null);
    return { rows, version };
  }

  /** Publishes the copy at `version` with its index built from `entries`. */
  private publishEntries(version: number): void {
    const entries = [...this.entries.values()];
    this.publish({
      version,
      index: createSearchIndex(entries, {
        text: (entry) => entry.name,
        code: (entry) => entry.barcode,
      }),
      products: new Map(entries.map((entry) => [entry.barcode, entry])),
      error: undefined,
    });
  }

  private publish(snapshot: CatalogSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}

/**
 * The copy of each Convex client: one in the browser, kept for as long as
 * the page is open; one per request on the server, where nothing loads.
 */
const copies = new WeakMap<ConvexReactClient, CatalogCopy>();

/** The copy of `orgId`'s catalog; a copy of another business is dropped. */
function catalogCopy(convex: ConvexReactClient, orgId: string): CatalogCopy {
  let copy = copies.get(convex);
  if (copy?.orgId !== orgId) {
    copy?.dispose();
    copy = new CatalogCopy(convex, orgId);
    copies.set(convex, copy);
  }
  return copy;
}

/**
 * The register's copy of the catalog: a typo-tolerant name search plus a
 * barcode map, built in the browser from a compact projection (id, barcode,
 * name, price, promotion) loaded once with one-shot queries: 17k products
 * are about 1.3 MB and build in well under a second. Nothing here is a live
 * subscription except the catalogVersion counter, which triggers a
 * background fetch of what changed after a catalog edit or import, so the
 * register never holds 17k live documents. The copy outlives the register
 * (see CatalogCopy), so a visit to another page does not reload it.
 *
 * Scans resolve against this copy, with no round trip, which is what keeps
 * the register ringing up items through a network outage (Argentine links
 * drop for minutes at a time). The copy can lag a catalog edit by a second
 * or so while online and for the whole outage while offline; that only
 * affects what the screen shows, because the server prices every line
 * again from the live catalog when the ticket is billed.
 */
export function useCatalogIndex(orgId: string): CatalogIndexState {
  const convex = useConvex();
  const copy = catalogCopy(convex, orgId);
  const snapshot = useSyncExternalStore(
    copy.subscribe,
    copy.getSnapshot,
    copy.getSnapshot,
  );
  const { data: version } = useQuery(
    convexQuery(api.products.catalogVersion, {}),
  );
  // The first load starts as soon as the version is known; later changes
  // wait for the catalog to settle (an import bumps it once per batch).
  const debouncedVersion = useDebounced(version, RELOAD_DELAY_MS);
  const settledVersion =
    snapshot.version === undefined ? version : debouncedVersion;

  useEffect(() => {
    if (settledVersion !== undefined) copy.request(settledVersion);
  }, [copy, settledVersion]);

  return {
    index: snapshot.index,
    products: snapshot.products,
    loading:
      version === undefined ||
      snapshot.version === undefined ||
      snapshot.version < version,
    error: snapshot.error,
    count: snapshot.products?.size ?? 0,
  };
}
