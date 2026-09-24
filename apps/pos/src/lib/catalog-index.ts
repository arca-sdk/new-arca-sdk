import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex } from "convex/react";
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

/**
 * The register's copy of the catalog: a typo-tolerant name search plus a
 * barcode map, built in the browser from a compact projection (id, barcode,
 * name, price, promotion) loaded once with one-shot queries: 17k products
 * are about 1.3 MB and build in well under a second. Nothing here is a live
 * subscription except the catalogVersion counter, which triggers a
 * background reload after a catalog edit or import, so the register never
 * holds 17k live documents.
 *
 * Scans resolve against this copy, with no round trip, which is what keeps
 * the register ringing up items through a network outage (Argentine links
 * drop for minutes at a time). The copy can lag a catalog edit by a second
 * or so while online and for the whole outage while offline; that only
 * affects what the screen shows, because the server prices every line
 * again from the live catalog when the ticket is billed.
 */
export function useCatalogIndex(): CatalogIndexState {
  const convex = useConvex();
  const { data: version } = useQuery(
    convexQuery(api.products.catalogVersion, {}),
  );
  const [state, setState] = useState<
    | {
        version: number;
        index: SearchIndex<CatalogEntry>;
        products: ReadonlyMap<string, CatalogEntry>;
      }
    | undefined
  >();
  const [error, setError] = useState<string | undefined>();
  // The first load starts as soon as the version is known; later changes
  // wait for the catalog to settle (an import bumps it once per batch).
  const debouncedVersion = useDebounced(version, RELOAD_DELAY_MS);
  const settledVersion = state === undefined ? version : debouncedVersion;

  useEffect(() => {
    if (settledVersion === undefined) return;
    const signal = { cancelled: false };

    async function load(): Promise<void> {
      const entries: CatalogEntry[] = [];
      let cursor: string | null = null;
      do {
        const page: {
          page: CatalogEntry[];
          isDone: boolean;
          continueCursor: string;
        } = await convex.query(api.products.searchEntries, {
          paginationOpts: { numItems: PAGE_SIZE, cursor },
        });
        entries.push(...page.page);
        cursor = page.isDone ? null : page.continueCursor;
      } while (cursor !== null && !signal.cancelled);
      if (signal.cancelled) return;
      setState({
        version: settledVersion!,
        index: createSearchIndex(entries, {
          text: (entry) => entry.name,
          code: (entry) => entry.barcode,
        }),
        products: new Map(entries.map((entry) => [entry.barcode, entry])),
      });
      setError(undefined);
    }

    // A failed load (network, session) is retried with backoff until it
    // succeeds or a newer version supersedes it, so the register never
    // stays without name search after a transient failure.
    (async () => {
      for (let attempt = 0; !signal.cancelled; attempt += 1) {
        try {
          await load();
          return;
        } catch (cause) {
          console.error("[Índice del catálogo]", cause);
          if (signal.cancelled) return;
          setError(cause instanceof Error ? cause.message : String(cause));
          await delay(Math.min(RETRY_MIN_MS * 2 ** attempt, RETRY_MAX_MS));
        }
      }
    })();
    return () => {
      signal.cancelled = true;
    };
  }, [convex, settledVersion]);

  return {
    index: state?.index,
    products: state?.products,
    loading: version === undefined || state?.version !== version,
    error,
    count: state?.products.size ?? 0,
  };
}
