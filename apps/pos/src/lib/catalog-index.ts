import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex } from "convex/react";
import { createSearchIndex, type SearchIndex } from "@arca-sdk/core/search";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { useDebounced } from "./use-debounced.ts";

/** What the register's name search knows about a product. */
export interface CatalogEntry {
  _id: Id<"products">;
  barcode: string;
  name: string;
  unitPriceCents: number;
}

/** Products per one-shot page while the index loads. */
const PAGE_SIZE = 2000;
/** An import bumps the version once per batch; reload once it settles. */
const RELOAD_DELAY_MS = 1000;

export interface CatalogIndexState {
  /** Undefined until the first load finishes. */
  index: SearchIndex<CatalogEntry> | undefined;
  /** True while the first load or a reload after a catalog change runs. */
  loading: boolean;
  count: number;
}

/**
 * The typo-tolerant name search over the whole catalog, built in the
 * browser from a compact projection (id, barcode, name, price) loaded once
 * with one-shot queries: 17k products are about 1.3 MB and build in well
 * under a second. Nothing here is a live subscription except the
 * catalogVersion counter, which triggers a background reload after a
 * catalog edit or import, so the register never holds 17k live documents.
 * A hit is priced by the server when it is added, so a stale entry can
 * never misprice a line.
 */
export function useCatalogIndex(): CatalogIndexState {
  const convex = useConvex();
  const { data: version } = useQuery(
    convexQuery(api.products.catalogVersion, {}),
  );
  const [state, setState] = useState<
    { version: number; index: SearchIndex<CatalogEntry>; count: number } | undefined
  >();
  // The first load starts as soon as the version is known; later changes
  // wait for the catalog to settle (an import bumps it once per batch).
  const debouncedVersion = useDebounced(version, RELOAD_DELAY_MS);
  const settledVersion = state === undefined ? version : debouncedVersion;

  useEffect(() => {
    if (settledVersion === undefined) return;
    let cancelled = false;
    (async () => {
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
      } while (cursor !== null && !cancelled);
      if (cancelled) return;
      setState({
        version: settledVersion,
        index: createSearchIndex(entries, {
          text: (entry) => entry.name,
          code: (entry) => entry.barcode,
        }),
        count: entries.length,
      });
    })().catch((error: unknown) => {
      console.error("[Índice del catálogo]", error);
    });
    return () => {
      cancelled = true;
    };
  }, [convex, settledVersion]);

  return {
    index: state?.index,
    loading: version === undefined || state?.version !== version,
    count: state?.count ?? 0,
  };
}
