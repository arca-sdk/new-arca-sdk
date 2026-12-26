import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex, type ConvexReactClient } from "convex/react";
import { createSearchIndex, type SearchIndex } from "@arca-sdk/core/search";
import type { ProductDiscount } from "@arca-sdk/core/invoice";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resolveScan, scannedLine, type ScaleTemplate } from "./barcodes.ts";
import { browserCatalogStore, type CatalogStore } from "./catalog-storage.ts";
import { withTimeout } from "./connection.ts";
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
  /** Whether a whole-ticket discount reaches the product at all; absent → yes. */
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
  /** The counter `version` comes from (see products.catalogVersionNow). */
  counter: string | null;
}

/** Products per one-shot page while the index loads. */
const PAGE_SIZE = 2000;
/** An import bumps the version once per batch; fetch once it settles. */
const RELOAD_DELAY_MS = 1000;
/** A failed load is retried with backoff between these bounds. */
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 30_000;
/**
 * How long the copy kept in the browser may take to read before the
 * register downloads the catalog instead. A read takes milliseconds, but
 * some Safari versions never answer the first IndexedDB open at all.
 */
const RESTORE_TIMEOUT_MS = 3000;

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

/** Rows shown at once in the product search. */
const MAX_HITS = 12;

/** F3 accepts partial names and codes by hand, but a scan identifies one product. */
export function productSearchHits(
  catalog: Pick<CatalogIndexState, "index" | "products">,
  query: { text: string; scanned: boolean },
  templates: readonly ScaleTemplate[] = [],
): { hits: CatalogEntry[]; error?: string } {
  const code = query.text.trim();
  if (!code) return { hits: [] };
  if (!query.scanned) return { hits: catalog.index?.search(code, MAX_HITS) ?? [] };

  // Never offer a prefix or a similar name for an unknown barcode.
  const { products } = catalog;
  if (!products) return { hits: [] };
  const resolved = resolveScan(code, templates, products);
  if (!resolved) return { hits: [] };
  try {
    // Keep the product id for stock and the full label for the price and pick.
    return { hits: [scannedLine(code, resolved.product, resolved.scale)] };
  } catch (error) {
    return { hits: [], error: (error as Error).message };
  }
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
 * finds it loaded, and it is kept in the browser (`store`), so reloading the
 * page or restarting the register opens with the copy of the last visit.
 * The whole catalog is downloaded once per browser (for 17k products, about
 * 5 MB of database reads); after that, a new catalog version only fetches
 * the products that changed since the version the copy holds (see
 * products.catalogChanges), a few hundred bytes each.
 */
export class CatalogCopy {
  private snapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  /** Every product the copy holds, by id: what catalogChanges patches. */
  private entries = new Map<Id<"products">, CatalogEntry>();
  /** Positions in Map insertion order. Price and promotion edits preserve them. */
  private search: SearchIndex<number> | undefined;
  /** The counter the copy's version comes from. */
  private counter: string | null = null;
  /** Settles once the copy kept in the browser, if any, is loaded. */
  private readonly restored: Promise<void>;
  /**
   * Whether the copy came from the browser and the server has not been
   * asked about it yet: a database reset may have started a new counter
   * that happens to be at the same version, so a matching number alone
   * does not prove the copy current.
   */
  private unconfirmed = false;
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
    private readonly store?: CatalogStore,
  ) {
    this.restored = this.restore();
  }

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
   * holds, or the copy kept in the browser was not checked yet. A lower
   * version is usually a subscription lagging behind the copy, and the
   * fetch comes back empty; but it may be a counter that went back (see
   * sync), which only the server can tell.
   */
  private outdated(): boolean {
    return (
      this.wanted !== undefined &&
      (this.unconfirmed || this.wanted !== this.snapshot.version)
    );
  }

  private async run(): Promise<void> {
    this.running = true;
    // The copy kept in the browser saves the download it would start now.
    await this.restored;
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
        this.unconfirmed = false;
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
    if (changes.counter !== this.counter || changes.version < since) {
      // A new counter (a database reset) or one that went back (a restored
      // backup): the copy cannot tell what changed, so it starts over.
      await this.loadAll();
      return;
    }
    for (const row of changes.rows) {
      if ("removed" in row) {
        this.entries.delete(row._id);
        this.search = undefined;
      } else {
        const old = this.entries.get(row._id);
        if (old?.name !== row.name || old.barcode !== row.barcode) {
          this.search = undefined;
        }
        this.entries.set(row._id, row);
      }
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
      this.persist(changes.version);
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
    this.search = undefined;
    this.counter = all.counter;
    this.publishEntries(all.version);
    this.persist(all.version);
  }

  /** Starts from the copy the browser kept on the last visit, if any. */
  private async restore(): Promise<void> {
    if (!this.store) return;
    let stored;
    try {
      stored = await withTimeout(
        this.store.read(),
        RESTORE_TIMEOUT_MS,
        "el navegador no respondió a tiempo",
      );
    } catch (cause) {
      // A browser that refuses (a private window, a full disk) or never
      // answers only costs the download the copy would have saved.
      console.warn("[Índice del catálogo] No se pudo leer la copia.", cause);
    }
    if (!stored || this.disposed) return;
    try {
      this.entries = new Map(stored.entries.map((entry) => [entry._id, entry]));
      this.counter = stored.counter;
      this.unconfirmed = true;
      this.publishEntries(stored.version);
    } catch (cause) {
      // A copy the register cannot use must not stop it from loading the
      // catalog (run waits on this): it is treated as no copy at all.
      console.warn("[Índice del catálogo] No se pudo usar la copia.", cause);
      this.entries = new Map();
      this.counter = null;
      this.unconfirmed = false;
      // publish() may have taken it in before a listener threw.
      this.snapshot = EMPTY_SNAPSHOT;
    }
  }

  /**
   * Keeps the copy for the next visit. Not before the catalog has a version
   * counter (its first edit creates it): until then a database reset back to
   * no counter would look the same, and the check on restore could not tell
   * the kept copy from the new catalog.
   */
  private persist(version: number): void {
    if (this.counter === null) return;
    this.store
      ?.write({
        version,
        counter: this.counter,
        entries: [...this.entries.values()],
      })
      .catch((cause: unknown) => {
        console.warn(
          "[Índice del catálogo] No se pudo guardar la copia.",
          cause,
        );
      });
  }

  /**
   * Every page of a paginated query and the version (and counter) of the
   * first page: the copy holds every change up to it once all the pages are
   * applied (see products.searchEntries). Undefined once the copy is
   * disposed.
   */
  private async pages<Row>(
    fetchPage: (cursor: string | null) => Promise<CatalogPage<Row>>,
  ): Promise<
    { rows: Row[]; version: number; counter: string | null } | undefined
  > {
    const rows: Row[] = [];
    let first: CatalogPage<Row> | undefined;
    let cursor: string | null = null;
    for (;;) {
      const page: CatalogPage<Row> = await fetchPage(cursor);
      if (this.disposed) return undefined;
      if (first !== undefined && page.counter !== first.counter) {
        // The database was reset between two pages, which then describe two
        // different catalogs: start over from the first page.
        rows.length = 0;
        first = undefined;
        cursor = null;
        continue;
      }
      first ??= page;
      rows.push(...page.page);
      if (page.isDone) {
        return { rows, version: first.version, counter: first.counter };
      }
      cursor = page.continueCursor;
    }
  }

  /** Publishes the copy at `version` with its index built from `entries`. */
  private publishEntries(version: number): void {
    const entries = [...this.entries.values()];
    // Bind hits to this snapshot, never the mutable map or a previous
    // wrapper. A new barcode map also tells open carts to reprice.
    const at = (position: number) => entries[position]!;
    const search = (this.search ??= createSearchIndex([...entries.keys()], {
      text: (position) => at(position).name,
      code: (position) => at(position).barcode,
    }));
    const products = new Map<string, CatalogEntry>();
    for (const entry of entries) products.set(entry.barcode, entry);
    this.publish({
      version,
      index: {
        search: (query, limit) => search.search(query, limit).map(at),
        searchWithScores: (query, limit) =>
          search.searchWithScores(query, limit).map(({ item, score }) => ({
            item: at(item),
            score,
          })),
      },
      products,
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

/**
 * The copy of `orgId`'s catalog; a copy of another business is dropped. The
 * browser keeps one per deployment and business, so neither a dev backend
 * nor another business ever reads it.
 */
function catalogCopy(convex: ConvexReactClient, orgId: string): CatalogCopy {
  let copy = copies.get(convex);
  if (copy?.orgId !== orgId) {
    copy?.dispose();
    copy = new CatalogCopy(
      convex,
      orgId,
      browserCatalogStore(`${convex.url} ${orgId}`),
    );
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
 * and is kept in the browser (see CatalogCopy), so neither a visit to
 * another page nor a reload downloads it again.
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
