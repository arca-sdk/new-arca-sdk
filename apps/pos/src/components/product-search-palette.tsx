import { useState } from "react";
import { Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Input } from "@arca-sdk/ui/components/input";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import { cn } from "@arca-sdk/ui/lib/utils";
import { formatCents } from "@arca-sdk/core/format";
import type { CatalogEntry, CatalogIndexState } from "#/lib/catalog-index.ts";
import { useDebounced } from "#/lib/use-debounced.ts";

/** Rows shown at once: enough to disambiguate, few enough to read. */
const MAX_HITS = 12;
/** Pause after the last keystroke before the index is queried. */
const SEARCH_DELAY_MS = 100;

/**
 * The product lookup behind F3: a modal with a typo-tolerant search over the
 * catalog by name or code. Picking a row hands its barcode back, so the line
 * is priced by the same server lookup a scan uses. It closes after one pick,
 * like the lookup window of a classic register, and returns the focus to
 * `returnFocusTo` (the scan field) so the next scan lands where it should.
 */
export function ProductSearchPalette({
  open,
  onOpenChange,
  catalog,
  onPick,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: CatalogIndexState;
  onPick: (entry: CatalogEntry) => void;
  returnFocusTo: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[15%] -translate-y-0 gap-3 sm:max-w-xl"
        finalFocus={returnFocusTo}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Search className="size-4" />
            Buscar producto
          </DialogTitle>
          <DialogDescription>
            Escribí parte del nombre o del código (sirve con errores de
            tipeo). <Kbd>↑</Kbd> <Kbd>↓</Kbd> para elegir, <Kbd>Enter</Kbd>{" "}
            para agregar, <Kbd>Esc</Kbd> para volver.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the dialog, so the query resets on every open. */}
        <PaletteBody catalog={catalog} onPick={onPick} />
      </DialogContent>
    </Dialog>
  );
}

function PaletteBody({
  catalog,
  onPick,
}: {
  catalog: CatalogIndexState;
  onPick: (entry: CatalogEntry) => void;
}) {
  const [query, setQuery] = useState("");
  /** Index into `hits` of the row Enter would add. */
  const [highlighted, setHighlighted] = useState(0);
  const debouncedQuery = useDebounced(query.trim(), SEARCH_DELAY_MS);
  const hits = searchHits(catalog, debouncedQuery);
  const active = Math.min(highlighted, Math.max(hits.length - 1, 0));

  function pickActive() {
    const text = query.trim();
    // Enter before the pause elapsed searches on the spot, so a fast typist
    // never adds the previous query's row.
    const current = debouncedQuery === text ? hits : searchHits(catalog, text);
    const pick = current[Math.min(active, Math.max(current.length - 1, 0))];
    if (pick) onPick(pick);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    // A key another handler already consumed (e.g. a scan's Enter) is not
    // also a pick.
    if (event.defaultPrevented) return;
    if (event.key === "Enter") {
      event.preventDefault();
      pickActive();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      // Arrows before any hit keep the index at 0, so the first row is
      // highlighted once the hits arrive.
      if (hits.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlighted(Math.min(Math.max(active + step, 0), hits.length - 1));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Input
        autoFocus
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlighted(0);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Nombre o código"
        autoComplete="off"
        aria-label="Nombre o código del producto"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={hits.length > 0}
        aria-controls="product-search-results"
        aria-activedescendant={
          hits.length > 0 ? `product-search-result-${active}` : undefined
        }
      />
      {catalog.index === undefined ? (
        <p className="px-1 text-sm text-muted-foreground">
          {catalog.error
            ? `No se pudo preparar la búsqueda (${catalog.error}); reintentando…`
            : "Preparando la búsqueda…"}
        </p>
      ) : debouncedQuery !== "" && hits.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">
          Ningún producto coincide con «{debouncedQuery}».
        </p>
      ) : (
        <ul
          id="product-search-results"
          role="listbox"
          aria-label="Productos que coinciden"
          className="-mx-1 max-h-[50vh] overflow-y-auto"
        >
          {hits.map((entry, index) => (
            <li
              key={entry._id}
              id={`product-search-result-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn(
                "flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-2 text-sm",
                index === active && "bg-accent text-accent-foreground",
              )}
              // Keep the focus (and the caret) in the input on click.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlighted(index)}
              onClick={() => onPick(entry)}
            >
              <span className="truncate font-medium">{entry.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {entry.barcode} · {formatCents(entry.unitPriceCents)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function searchHits(catalog: CatalogIndexState, query: string): CatalogEntry[] {
  if (query === "" || !catalog.index) return [];
  return catalog.index.search(query, MAX_HITS);
}
