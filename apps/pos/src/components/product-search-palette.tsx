import { useLayoutEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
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
import { catalogPriceText, type ScaleTemplate } from "#/lib/barcodes.ts";
import {
  productSearchHits,
  type CatalogEntry,
  type CatalogIndexState,
} from "#/lib/catalog-index.ts";
import { useServerConnection } from "#/lib/connection.ts";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { useDebounced } from "#/lib/use-debounced.ts";
import { useScanner } from "#/lib/use-scanner.ts";

/** Pause after the last keystroke before the index is queried. */
const SEARCH_DELAY_MS = 100;

interface SearchProps {
  open: boolean;
  catalog: CatalogIndexState;
  onPick: (entry: CatalogEntry) => void;
  /** Only checkout opts in. During returns the enclosing dialog owns scans. */
  scanTemplates?: readonly ScaleTemplate[];
}

/**
 * The product lookup behind F3: a modal with a typo-tolerant search over the
 * catalog by name or code. Picking a row hands its barcode back, so the line
 * is priced by the same lookup a scan uses. It closes after one pick,
 * like the lookup window of a classic register, and returns the focus to
 * `returnFocusTo` (the scan field) so the next scan lands where it should.
 * Each row also shows the product's stock, read live for the rows on screen.
 */
export function ProductSearchPalette({
  onOpenChange,
  returnFocusTo,
  ...search
}: SearchProps & {
  onOpenChange: (open: boolean) => void;
  returnFocusTo: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={search.open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[15%] -translate-y-0 gap-3 sm:max-w-2xl"
        finalFocus={returnFocusTo}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Search className="size-4" />
            Buscar producto
          </DialogTitle>
          <DialogDescription>
            {search.scanTemplates
              ? "Escaneá para consultar o escribí parte del nombre o del código."
              : "Escribí parte del nombre o del código (sirve con errores de tipeo)."}{" "}
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> para elegir, <Kbd>Enter</Kbd>{" "}
            para agregar, <Kbd>Esc</Kbd> para volver.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the dialog, so the query resets on every open. */}
        <PaletteBody {...search} />
      </DialogContent>
    </Dialog>
  );
}

function PaletteBody({
  open,
  catalog,
  onPick,
  scanTemplates,
}: SearchProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState({ text: "", scanned: false });
  /** Index into `hits` of the row Enter would add. */
  const [highlighted, setHighlighted] = useState(0);
  // A scan is already complete. Its Enter was consumed by useScanner, so
  // the cashier can check the price and stock before choosing to add it.
  useScanner((code) => {
    setQuery({ text: code, scanned: true });
    setHighlighted(0);
  }, open && scanTemplates !== undefined);
  useLayoutEffect(() => {
    if (query.scanned) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [query]);

  const debounced = useDebounced(query, SEARCH_DELAY_MS);
  const shown = query.scanned ? query : debounced;
  const { hits, error } = productSearchHits(catalog, shown, scanTemplates);
  const active = Math.min(highlighted, Math.max(hits.length - 1, 0));
  const stock = useHitsStock(hits);

  function pickActive() {
    // Enter before the pause elapsed searches on the spot, so a fast typist
    // never adds the previous query's row.
    const current =
      shown === query
        ? hits
        : productSearchHits(catalog, query, scanTemplates).hits;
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
    // min-w-0: the dialog is a grid, whose column would otherwise widen to
    // the longest name and push the list past a narrow screen's edge.
    <div className="flex min-w-0 flex-col gap-2">
      <Input
        ref={inputRef}
        autoFocus
        value={query.text}
        onChange={(event) => {
          setQuery({ text: event.target.value, scanned: false });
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
      ) : shown.text.trim() !== "" && hits.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">
          {error ?? `Ningún producto coincide con «${shown.text.trim()}».`}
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
                "flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-2 text-sm sm:flex-nowrap",
                index === active && "bg-accent text-accent-foreground",
              )}
              // Keep the focus (and the caret) in the input on click.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlighted(index)}
              onClick={() => onPick(entry)}
            >
              {/* A line of its own on a narrow screen, where the details wrap below. */}
              <span className="basis-full truncate font-medium sm:basis-auto">
                {entry.name}
              </span>
              <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                {entry.barcode} · {catalogPriceText(entry)}
              </span>
              <StockCell quantity={stock.get(entry._id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Units on hand of each hit, by id. The catalog index leaves stock out
 * (every sale changes it), so it comes from a live query over the rows on
 * screen. A product whose stock is not tracked, or not known yet, is
 * absent. The previous hits' stock stays while the next loads, so narrowing
 * the query doesn't blank the column; but none shows while the register is
 * offline, where the last result would be a count sales have since moved.
 */
function useHitsStock(hits: CatalogEntry[]): Map<Id<"products">, number> {
  const { offline } = useServerConnection();
  const { data: products } = useQuery({
    ...convexQuery(
      api.products.productsByIds,
      hits.length > 0 ? { ids: hits.map((hit) => hit._id) } : "skip",
    ),
    placeholderData: keepPreviousData,
  });
  if (offline) return new Map();
  return new Map(
    (products ?? []).flatMap((product) =>
      product.stockQuantity === undefined
        ? []
        : [[product._id, product.stockQuantity] as const],
    ),
  );
}

/** Fixed width, so the stock lines up across rows; blank when unknown. */
function StockCell({ quantity }: { quantity: number | undefined }) {
  return (
    <span
      className={cn(
        "w-24 shrink-0 text-right tabular-nums",
        quantity !== undefined && quantity <= 0
          ? "text-destructive"
          : "text-muted-foreground",
      )}
    >
      {quantity !== undefined &&
        `Stock ${quantity.toLocaleString("es-AR", { maximumFractionDigits: 3 })}`}
    </span>
  );
}
