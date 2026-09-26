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

/** Products per one-shot page while the index loads. */
const PAGE_SIZE = 2000;
/** An import bumps the version once per batch; reload once it settles. */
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
  /** True while the first load or a reload after a catalog change runs. */
  loading: boolean;
  /** The last load failure while a retry is pending; cleared on success. */
  error: string | undefined;
  count: number;
}

/** The copy as the register reads it; replaced whole on every change. */
export interface CatalogSnapshot {
  /** The catalog version the copy holds; undefined until the first load. */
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
 * finds it loaded: only a new catalog version downloads the catalog again,
 * which for 17k products means about 5 MB of database reads.
 */
export class CatalogCopy {
  private snapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  /** The version the register asked for last. */
  private wanted: number | undefined;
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
   * Brings the copy to `version`. A request for another version while a
   * load runs abandons that load at its next page and starts over.
   */
  request(version: number): void {
    const changed = version !== this.wanted;
    this.wanted = version;
    if (changed) this.wake?.();
    if (!this.running) void this.run();
  }

  /** Stops loading for good: the session moved to another business. */
  dispose(): void {
    this.disposed = true;
    this.wake?.();
  }

  private async run(): Promise<void> {
    this.running = true;
    // A failed load (network, session) is retried with backoff until it
    // succeeds or a newer version supersedes it, so the register never
    // stays without name search after a transient failure.
    let attempt = 0;
    while (
      !this.disposed &&
      this.wanted !== undefined &&
      this.wanted !== this.snapshot.version
    ) {
      const version = this.wanted;
      try {
        const entries = await this.load(
          () => this.disposed || this.wanted !== version,
        );
        if (entries === undefined) continue;
        this.publish({
          version,
          index: createSearchIndex(entries, {
            text: (entry) => entry.name,
            code: (entry) => entry.barcode,
          }),
          products: new Map(entries.map((entry) => [entry.barcode, entry])),
          error: undefined,
        });
        attempt = 0;
      } catch (cause) {
        console.error("[Índice del catálogo]", cause);
        if (this.disposed) break;
        if (this.wanted !== version) {
          // A newer version came in while this load was failing: it arrived
          // through the network, so it is loaded at once (see backoff).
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

  /** Every product on sale, or undefined once `stale` gives the load up. */
  private async load(stale: () => boolean): Promise<CatalogEntry[] | undefined> {
    const entries: CatalogEntry[] = [];
    let cursor: string | null = null;
    do {
      const page: {
        page: CatalogEntry[];
        isDone: boolean;
        continueCursor: string;
      } = await this.source.query(api.products.searchEntries, {
        paginationOpts: { numItems: PAGE_SIZE, cursor },
      });
      if (stale()) return undefined;
      entries.push(...page.page);
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor !== null);
    return entries;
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
 * background reload after a catalog edit or import, so the register never
 * holds 17k live documents. The copy outlives the register (see
 * CatalogCopy), so a visit to another page does not reload it.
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
    loading: version === undefined || snapshot.version !== version,
    error: snapshot.error,
    count: snapshot.products?.size ?? 0,
  };
}
