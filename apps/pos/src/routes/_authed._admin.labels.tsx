import { memo, useEffect, useId, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated, useConvex, usePaginatedQuery } from "convex/react";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { Minus, Plus, Printer } from "lucide-react";
import { errorMessage } from "#/lib/errors";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@arca-sdk/ui/components/alert-dialog";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import {
  ivaRateLabel,
  netFromGrossCents,
  pricePerReferenceUnitCents,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatIsoDate,
  formatNetContent,
  formatTime,
  type NetContent,
  referenceUnitLabel,
  toIsoDate,
} from "@arca-sdk/core/format";
import {
  barcodeFormat,
  barcodeModules,
  quietZoneModules,
} from "#/lib/barcode.ts";
import { catalogPriceText, sellsByScaleLabel } from "#/lib/barcodes.ts";
import {
  addOneCopy,
  chunkIntoPages,
  CUSTOM_PRESET_KEY,
  type CustomLabelSize,
  customSheetPreset,
  customSizeProblem,
  DEFAULT_CUSTOM_SIZE,
  DEFAULT_PRESET_KEY,
  formatMm,
  formatPricePt,
  formatSheetGrid,
  isValidCustomSize,
  LABEL_PADDING_X_MM,
  LABEL_PADDING_Y_MM,
  labelLayout,
  labelPriceText,
  type LabelInsets,
  labelSafeInsets,
  MAX_COPIES,
  MAX_PICKED_PRODUCTS,
  type LabelPick,
  nameOnlyLabelPt,
  pickOneOfEach,
  parseMm,
  PRICE_SIGN_SCALE,
  readPricePt,
  setPickCount,
  SHEET_PRESETS,
  sheetPresetFor,
  type SheetPreset,
} from "#/lib/labels.ts";
import { netContentOf } from "#/lib/net-content.ts";
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { useDebounced } from "#/lib/use-debounced.ts";

export const Route = createFileRoute("/_authed/_admin/labels")({
  component: LabelsPage,
});

const PRESET_STORAGE_KEY = "label-sheet-preset";
const CUSTOM_SIZE_STORAGE_KEY = "label-custom-size";
const BORDERS_STORAGE_KEY = "label-borders";
const PRICE_PT_STORAGE_KEY = "label-price-pt";
const THOUSANDS_DOT_STORAGE_KEY = "label-thousands-dot";

/**
 * Keeps a label preference for the next visit, or drops it with `null`.
 * A full or blocked storage (private windows, some kiosks) only loses the
 * memory of the choice: the page keeps working with the value in state.
 */
function storePreference(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`No se pudo guardar la preferencia ${key} de etiquetas.`, error);
  }
}

/**
 * A label preference kept from an earlier visit; null when there's none,
 * outside the browser, or when the storage is blocked (reading it throws
 * then), so the page opens with the defaults.
 */
function readPreference(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storedPresetKey(): string {
  return readPreference(PRESET_STORAGE_KEY) ?? DEFAULT_PRESET_KEY;
}

/** The custom label size last printed from this browser, if it still reads as one. */
function storedCustomSize(): CustomLabelSize {
  try {
    const stored: unknown = JSON.parse(
      readPreference(CUSTOM_SIZE_STORAGE_KEY) ?? "null",
    );
    if (
      typeof stored === "object" &&
      stored !== null &&
      "widthMm" in stored &&
      "heightMm" in stored &&
      typeof stored.widthMm === "number" &&
      typeof stored.heightMm === "number"
    ) {
      const size = { widthMm: stored.widthMm, heightMm: stored.heightMm };
      if (isValidCustomSize(size)) return size;
    }
  } catch {
    // Not JSON: fall through to the default.
  }
  return DEFAULT_CUSTOM_SIZE;
}

/**
 * Cut guides default to on: plain A4 paper is the common case and the lines
 * show where to cut. Adhesive sheets are pre-cut, so there they're turned off.
 */
function storedBorders(): boolean {
  return readPreference(BORDERS_STORAGE_KEY) !== "off";
}

/** The thousands dot in the price defaults to on: "5.900" reads at a glance. */
function storedThousandsDot(): boolean {
  return readPreference(THOUSANDS_DOT_STORAGE_KEY) !== "off";
}

/**
 * The price size last picked in this browser, in points; undefined for the
 * automatic one (the largest the label holds), which is the default.
 */
function storedPricePt(): number | undefined {
  const entry = readPricePt(readPreference(PRICE_PT_STORAGE_KEY) ?? "");
  return entry.ok ? entry.pt : undefined;
}

function presetLabel(title: string, detail: string) {
  return (
    <span className="text-balance whitespace-normal">
      {title}
      <span className="block text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}

const presetItems = [
  ...SHEET_PRESETS.map((preset) => ({
    label: presetLabel(formatSheetGrid(preset), preset.name),
    value: preset.key,
  })),
  {
    label: presetLabel("Otra medida", "Ancho × alto en mm"),
    value: CUSTOM_PRESET_KEY,
  },
];

/** Products per request while the picker loads the whole queue. */
const PAGE_SIZE = 200;
/** A product row's height before it is measured (one line of name). */
const ROW_HEIGHT_PX = 53;
/**
 * Products per block of stand-ins (see StandIns): a scroll re-renders only
 * the blocks the mounted rows reach into, not one stand-in per product.
 */
const STAND_IN_BLOCK = 100;
/** Mirrors products.SEARCH_LIMIT: past this many hits the term needs refining. */
const SEARCH_LIMIT = 50;
type Selection = LabelPick<Doc<"products">>;

/**
 * "500 g · $ 100,00/kg" — the pack size and the price per kilo, litre or
 * unit; undefined for a product without a content.
 */
function contentSummary(product: Doc<"products">): string | undefined {
  const content = netContentOf(product);
  if (content === undefined) return undefined;
  return `${formatNetContent(content)} · ${referencePrice(product.unitPriceCents, content)}`;
}

/** "$ 100,00/kg" — the price per kilo, litre or unit of a pack of `content`. */
function referencePrice(unitPriceCents: number, content: NetContent): string {
  const perReference = pricePerReferenceUnitCents(unitPriceCents, content);
  return `${formatCents(perReference)}/${referenceUnitLabel(content.unit)}`;
}

/** A pending product and the labelChangedAt of the data its label carries. */
type QueueEntry = { id: Id<"products">; labelChangedAt?: number };

/** What went to the printer: the picks as printed and the queue entries to clear. */
type PrintRun = {
  picks: Selection[];
  printed: QueueEntry[];
};

function LabelsPage() {
  return (
    /* The product query needs the Clerk identity on the Convex socket. */
    <Authenticated>
      <Labels />
    </Authenticated>
  );
}

/**
 * The page lists the label queue: the products whose label data changed
 * since their labels were last printed, the latest change first, so what a
 * price update or a delivery touched is at the top. Any other product (its
 * label got lost or torn) is found through the search, which covers the
 * whole catalog, and scanning its code adds a label of it. The whole queue
 * is listed, fetched a page at a time (after a big price update it can
 * hold thousands of products), and the catalog is searched on the server
 * like on the catalog page. The picked products travel with their counts
 * so the sheets can be built without the whole catalog in memory, and they
 * survive the list changing under them.
 */
function Labels() {
  const convex = useConvex();
  const productsQuery = useQuery(
    convexQuery(api.products.hasProducts, {}),
  );
  const markPrinted = useMutation({
    mutationFn: useConvexMutation(api.products.markLabelsPrinted),
  });
  // The same mutation, for the queue entries cleared without printing; its
  // own state keeps a failure in one prompt from showing in the other.
  const clearUnprinted = useMutation({
    mutationFn: useConvexMutation(api.products.markLabelsPrinted),
  });
  const [filter, setFilter] = useState("");
  const term = useDebounced(filter.trim(), 250);
  const searching = term !== "";
  // A quick search shouldn't discard all loaded pages. Pause paging while
  // searching and let a longer search release the queue's subscriptions.
  const releaseQueue = useDebounced(searching, searching ? 15_000 : 0);
  const page = usePaginatedQuery(
    api.products.listProductsForLabels,
    searching && releaseQueue ? "skip" : { pendingOnly: true },
    { initialNumItems: PAGE_SIZE },
  );
  // Each page asks for the next as soon as it lands, so the list ends up
  // holding the whole queue without a "cargar más".
  useEffect(() => {
    if (!searching && page.status === "CanLoadMore") page.loadMore(PAGE_SIZE);
  }, [searching, page.status, page.loadMore]);
  const loadingMore =
    !searching &&
    (page.status === "CanLoadMore" || page.status === "LoadingMore");
  const search = useQuery(
    convexQuery(api.products.searchProducts, searching ? { term } : "skip"),
  );
  /** Why the last scan added no label: an unknown code, or a failed lookup. */
  const [scanProblem, setScanProblem] = useState<string>();
  /**
   * Bumped by every scan and every edit of the field, so a lookup that
   * answers after either (a slow one) adds its label but keeps its message.
   */
  const scanGeneration = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  const clearPromptRef = useRef<HTMLDivElement>(null);
  const pickEachLabelId = useId();
  /** Product → the product and the number of label copies, in pick order. */
  const [copies, setCopies] = useState<Map<Id<"products">, Selection>>(
    new Map(),
  );
  const [presetKey, setPresetKey] = useState(storedPresetKey);
  const [customSize, setCustomSize] = useState(storedCustomSize);
  const [borders, setBorders] = useState(storedBorders);
  const [pricePt, setPricePt] = useState(storedPricePt);
  const [thousandsDot, setThousandsDot] = useState(storedThousandsDot);
  const preset = sheetPresetFor(presetKey, customSize);

  /** Takes a size the fields already validated (see CustomSizeFields). */
  function onCustomSizeChange(size: CustomLabelSize) {
    setCustomSize(size);
    storePreference(CUSTOM_SIZE_STORAGE_KEY, JSON.stringify(size));
  }

  function onPresetChange(value: string | null) {
    if (!value) return;
    setPresetKey(value);
    storePreference(PRESET_STORAGE_KEY, value);
  }

  function onBordersChange(next: boolean) {
    setBorders(next);
    storePreference(BORDERS_STORAGE_KEY, next ? "on" : "off");
  }

  function onThousandsDotChange(next: boolean) {
    setThousandsDot(next);
    storePreference(THOUSANDS_DOT_STORAGE_KEY, next ? "on" : "off");
  }

  /** Takes a size the field already validated, or undefined for the automatic one. */
  function onPricePtChange(next: number | undefined) {
    setPricePt(next);
    storePreference(
      PRICE_PT_STORAGE_KEY,
      next === undefined ? null : String(next),
    );
  }

  function setCopyCount(product: Doc<"products">, count: number) {
    setCopies(setPickCount(copies, product, String(count)));
    // A "+" or "−" click leaves the focus in the search field (see
    // keepFocus); selecting what's typed there makes the next scan replace
    // a name searched by hand instead of appending the code to it.
    const search = searchRef.current;
    if (search !== null && document.activeElement === search) search.select();
  }

  /**
   * A scanner types the code and sends Enter: that adds a label of the
   * product with exactly that code, and scanning it again adds another, so
   * the labels missing from a shelf are picked by scanning its products.
   * The code is looked up here because a scanner's Enter comes before the
   * debounced search has answered. It stays in the field, selected, so the
   * product's row (with its count) stays on screen and the next scan
   * replaces it. A code no product has adds nothing, and says so: a code
   * typed by hand may be the start of others, which the list still shows.
   */
  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.currentTarget.select();
    const code = filter.trim();
    if (code !== "") void addScanned(code);
  }

  async function addScanned(code: string) {
    const generation = ++scanGeneration.current;
    setScanProblem(undefined);
    const report = (problem: string) => {
      if (generation === scanGeneration.current) setScanProblem(problem);
    };
    try {
      const product = await convex.query(api.products.productByBarcode, {
        barcode: code,
      });
      if (product) {
        setCopies((current) => addOneCopy(current, product));
      } else {
        report(
          `No se sumó ninguna etiqueta: ningún producto tiene el código «${code}».`,
        );
      }
    } catch (error) {
      report(`No se pudo buscar el código «${code}»: ${(error as Error).message}`);
    }
  }

  function onFilterChange(value: string) {
    setFilter(value);
    scanGeneration.current++;
    setScanProblem(undefined);
  }

  // Undefined while the first page or a new search term is in flight, and
  // while the pages so far came back empty (they only held removed
  // products), so a pending list never reads as an empty one. The card
  // (and the search input, with its focus) stays mounted meanwhile.
  const visible = searching
    ? search.data
    : page.status === "LoadingFirstPage" ||
        (loadingMore && page.results.length === 0)
      ? undefined
      : page.results;
  const hasProducts = productsQuery.data;
  const loading = hasProducts === undefined || visible === undefined;

  const unpicked = visible?.filter((product) => !copies.has(product._id)) ?? [];
  const pickedAll = copies.size >= MAX_PICKED_PRODUCTS;
  /** What each "una etiqueta a cada uno" button picks: all, by scale or not. */
  const pickEachGroups = [
    {
      label: "Todos",
      title: "Una etiqueta de cada producto listado que todavía no tiene",
      products: unpicked,
    },
    {
      label: "De balanza",
      title:
        "Una etiqueta de cada producto de balanza listado que todavía no tiene",
      products: unpicked.filter((product) => sellsByScaleLabel(product)),
    },
    {
      label: "Sin balanza",
      title:
        "Una etiqueta de cada producto listado que no es de balanza y todavía no tiene",
      products: unpicked.filter((product) => !sellsByScaleLabel(product)),
    },
  ];

  /**
   * The picks with their current data, from a subscription on their ids:
   * a product edited after it was picked prints (and previews) as it is
   * now, not as it was, whether or not it is still on the list, and one
   * removed from the catalog drops out of the picks. The snapshot taken at
   * pick time only fills in while the subscription loads.
   */
  const pickedIds = Array.from(copies.keys());
  const { data: picked } = useQuery(
    convexQuery(
      api.products.productsByIds,
      pickedIds.length > 0 ? { ids: pickedIds } : "skip",
    ),
  );
  const live = new Map((picked ?? []).map((product) => [product._id, product]));
  const selected = Array.from(copies.values(), ({ product, count }) => ({
    product: live.get(product._id) ?? product,
    count,
  })).filter(({ product }) => picked === undefined || live.has(product._id));

  // A pick the subscription no longer returns (the product was removed) is
  // dropped from the picks themselves, not only from `selected`, so it
  // doesn't hold a place under the cap or come back as a stale snapshot.
  useEffect(() => {
    if (picked === undefined) return;
    if (Array.from(copies.keys()).every((id) => live.has(id))) return;
    setCopies(
      (current) => new Map(Array.from(current).filter(([id]) => live.has(id))),
    );
  }, [picked, copies]);

  /**
   * The run waiting for the cashier to say whether the labels came out.
   * The browser's print dialog reports neither printing nor cancelling, so
   * the queue is only cleared on that word; a cancelled dialog or a jammed
   * printer just answers no, and the picks stay to print again.
   */
  const [pendingRun, setPendingRun] = useState<PrintRun | null>(null);
  /**
   * The pending picks waiting for the cashier to confirm taking them off the
   * queue without printing (their shelf label is already right, say).
   */
  const [unprintedRun, setUnprintedRun] = useState<QueueEntry[] | null>(null);

  /**
   * The picks on the queue, with the timestamps of the data their labels
   * carry now (see products.markLabelsPrinted): what a print run or
   * "Sacar de pendientes" clears. A label printed again for a product off
   * the queue (one that got lost or torn) has nothing to clear.
   */
  const pendingPicked: QueueEntry[] = selected
    .filter(({ product }) => product.labelPending === true)
    .map(({ product }) => ({
      id: product._id,
      labelChangedAt: product.labelChangedAt,
    }));

  /**
   * Opens the print dialog and, once it closes, asks how it went. Only the
   * pending products are asked about (see pendingPicked).
   */
  function print() {
    // Captured before the dialog opens, so a product edited while it's open
    // stays pending.
    const run: PrintRun = { picks: selected, printed: pendingPicked };
    window.print();
    if (run.printed.length === 0) return;
    markPrinted.reset(); // A previous run's error is not this one's.
    setPendingRun(run);
  }

  /**
   * Takes the printed products out of the queue; a product edited meanwhile
   * stays. The prompt stays open until every batch went through, so a
   * failed one shows its error and can be retried instead of leaving
   * products pending behind a closed prompt.
   */
  async function confirmPrinted(run: PrintRun) {
    try {
      await markPrinted.mutateAsync({ printed: run.printed });
    } catch {
      return; // Rendered from markPrinted.error below.
    }
    // Refresh the pick-time snapshots of the picks still selected to what
    // was printed; counts changed or picks added meanwhile stay.
    setCopies((current) => {
      const next = new Map(current);
      for (const { product } of run.picks) {
        const pick = next.get(product._id);
        if (pick) next.set(product._id, { ...pick, product });
      }
      return next;
    });
    setPendingRun(null);
  }

  /**
   * Asks before taking the pending picks off the queue without printing:
   * nothing brings them back until their label data changes again. Taken
   * now, like a print run, so a product edited while the prompt is open
   * stays pending.
   */
  function askClearUnprinted() {
    clearUnprinted.reset(); // A previous try's error is not this one's.
    setUnprintedRun(pendingPicked);
  }

  /**
   * Takes the entries off the queue and drops the picks it cleared, which
   * had no labels to print. Picks off the queue stay, and so does one
   * edited while the prompt was open: it's still pending, with new data to
   * print. Like confirmPrinted, the prompt stays open on a failure so it
   * can be retried.
   */
  async function confirmClearUnprinted(entries: QueueEntry[]) {
    let cleared: Set<Id<"products">>;
    try {
      cleared = new Set(
        await clearUnprinted.mutateAsync({ printed: entries }),
      );
    } catch {
      return; // Rendered from clearUnprinted.error below.
    }
    setCopies(
      (current) =>
        new Map(Array.from(current).filter(([id]) => !cleared.has(id))),
    );
    setUnprintedRun(null);
  }

  /** The selection expanded to one entry per physical label, in pick order. */
  const labels = selected.flatMap(({ product, count }) =>
    Array.from({ length: count }, () => product),
  );
  const pages = chunkIntoPages(labels, preset.cols * preset.rows);

  const emptyMessage = searching
    ? `Ningún producto coincide con «${term}».`
    : "No hay etiquetas pendientes: cada producto tiene impresa su última etiqueta. Para imprimir la de cualquier producto, buscalo o escaneá su código.";

  return (
    <div className="flex flex-col gap-6">
      <Card className="print:hidden">
        <CardHeader>
          <CardTitle>Etiquetas de góndola</CardTitle>
          <CardDescription>
            Se listan los pendientes: los productos que cambiaron de nombre,
            precio, IVA o contenido (no de stock ni descuento) desde la última
            vez que se imprimió su etiqueta, del cambio más reciente al más
            antiguo; al cerrarse el diálogo de impresión, la página pregunta
            si salieron bien y recién entonces los saca de pendientes; para
            sacar a los elegidos sin imprimirlos (si la etiqueta de la góndola
            ya está bien, por ejemplo), usá «Sacar de pendientes». Para
            reponer la etiqueta de cualquier otro producto (una que se perdió
            o se rompió), buscalo por nombre o escaneá su código: cada escaneo
            suma una etiqueta. Elegí cuántas etiquetas imprimir de cada
            producto, o una de cada uno de los listados (de todos, solo de los
            de balanza o solo del resto): cada una lleva el nombre, el precio
            final bien grande (lo más grande que entra, o el tamaño en puntos
            que elijas en «Tamaño del precio»), el precio sin impuestos, un
            código de barras chico y, si el producto tiene contenido cargado,
            el contenido y el precio por
            kilo, por litro o por unidad. Los artículos de balanza sin precio
            en el catálogo llevan solo el nombre, bien grande: el precio lo
            pone la etiqueta de la balanza. Se imprimen en hojas A4 comunes o
            autoadhesivas desde el diálogo de impresión del navegador; imprimí
            al 100% de escala (&ldquo;sin ajustar a página&rdquo;) para que la
            grilla coincida con las etiquetas de la hoja. En papel común, los
            bordes marcan por dónde cortar. Sin el punto de miles, los precios
            largos entran más grandes.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            {hasProducts && (
              <Input
                ref={searchRef}
                autoFocus
                autoComplete="off"
                placeholder="Escaneá el código o buscá por nombre…"
                aria-label="Buscar en el catálogo"
                className="sm:max-w-xs"
                value={filter}
                onChange={(event) => onFilterChange(event.target.value)}
                onKeyDown={onSearchKeyDown}
              />
            )}
            <Select
              items={presetItems}
              value={presetKey}
              onValueChange={(next) => onPresetChange(next as string)}
            >
              <SelectTrigger
                className="w-72 max-w-full data-[size=default]:h-auto"
                aria-label="Formato de hoja"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {presetItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {presetKey === CUSTOM_PRESET_KEY && (
              <CustomSizeFields size={customSize} onChange={onCustomSizeChange} />
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={borders}
                onChange={(event) => onBordersChange(event.target.checked)}
              />
              Bordes para cortar
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={thousandsDot}
                onChange={(event) => onThousandsDotChange(event.target.checked)}
              />
              Punto de miles en el precio
            </label>
            <PricePtField pricePt={pricePt} onChange={onPricePtChange} />
          </div>
          {/* None of these buttons takes the focus from the search field
              (see keepFocus): a scanner's Enter on one would press it
              again, and on Quitar selección it would drop every label
              picked. */}
          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-labelledby={pickEachLabelId}
              className="flex flex-wrap items-center gap-2"
            >
              <span id={pickEachLabelId} className="text-sm">
                Una etiqueta a cada uno:
              </span>
              {pickEachGroups.map(({ label, title, products }) => (
                <Button
                  key={label}
                  type="button"
                  variant="outline"
                  disabled={products.length === 0 || pickedAll}
                  title={title}
                  onMouseDown={keepFocus}
                  onClick={() =>
                    setCopies((current) => pickOneOfEach(current, products))
                  }
                >
                  {label}
                </Button>
              ))}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-3">
              <span className="text-sm text-muted-foreground tabular-nums">
                {labels.length === 0
                  ? "Sin etiquetas"
                  : `${labels.length} etiqueta${labels.length === 1 ? "" : "s"} · ${pages.length} hoja${pages.length === 1 ? "" : "s"}`}
              </span>
              {copies.size > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  onMouseDown={keepFocus}
                  onClick={() => setCopies(new Map())}
                >
                  Quitar selección
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={pendingPicked.length === 0}
                title="Saca de pendientes los productos elegidos sin imprimir sus etiquetas"
                onMouseDown={keepFocus}
                onClick={askClearUnprinted}
              >
                Sacar de pendientes
              </Button>
              <Button
                type="button"
                disabled={labels.length === 0 || pendingRun !== null}
                onMouseDown={keepFocus}
                onClick={print}
              >
                <Printer /> Imprimir
              </Button>
            </div>
          </div>
          {/* Controlled without onOpenChange, so neither Escape nor a click
              outside closes it: the cashier has to answer. It opens on
              itself rather than on its first button, where a scanner's
              Enter would answer for them, and hands the focus back to the
              search field so the next scan lands there. */}
          <AlertDialog open={pendingRun !== null}>
            <AlertDialogContent
              ref={promptRef}
              initialFocus={promptRef}
              finalFocus={searchRef}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>¿Salieron bien las etiquetas?</AlertDialogTitle>
                <AlertDialogDescription>
                  {pendingRun &&
                    `Al confirmar, ${pendingRun.printed.length === 1 ? "el producto deja" : `los ${pendingRun.printed.length} productos dejan`} de estar pendientes. `}
                  Si la impresión se canceló o falló, dejalas pendientes para
                  imprimirlas de nuevo.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {markPrinted.isError && (
                <p role="alert" className="text-sm text-destructive">
                  No se pudieron sacar de pendientes:{" "}
                  {errorMessage(markPrinted.error)}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogAction
                  variant="outline"
                  disabled={markPrinted.isPending}
                  onClick={() => setPendingRun(null)}
                >
                  No, dejarlas pendientes
                </AlertDialogAction>
                <AlertDialogAction
                  disabled={markPrinted.isPending}
                  onClick={() => pendingRun && void confirmPrinted(pendingRun)}
                >
                  {markPrinted.isPending ? "Actualizando…" : "Sí, se imprimieron"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {/* Opens on itself and hands the focus back to the search field,
              like the prompt above, so a scanner's Enter neither confirms
              it nor misses the field afterwards. Escape cancels it, unless
              the products are already being taken off the queue. */}
          <AlertDialog
            open={unprintedRun !== null}
            onOpenChange={(open) => {
              if (!open && !clearUnprinted.isPending) setUnprintedRun(null);
            }}
          >
            <AlertDialogContent
              ref={clearPromptRef}
              initialFocus={clearPromptRef}
              finalFocus={searchRef}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {unprintedRun &&
                    `¿Sacar ${unprintedRun.length === 1 ? "1 producto" : `${unprintedRun.length} productos`} de pendientes sin imprimir?`}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {unprintedRun &&
                    `${unprintedRun.length === 1 ? "Vuelve" : "Cada uno vuelve"} a la lista la próxima vez que cambie su nombre, precio, IVA o contenido.`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {clearUnprinted.isError && (
                <p role="alert" className="text-sm text-destructive">
                  No se pudieron sacar de pendientes:{" "}
                  {errorMessage(clearUnprinted.error)}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={clearUnprinted.isPending}>
                  Cancelar
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={clearUnprinted.isPending}
                  onClick={() =>
                    unprintedRun && void confirmClearUnprinted(unprintedRun)
                  }
                >
                  {clearUnprinted.isPending
                    ? "Actualizando…"
                    : "Sacar de pendientes"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {pickedAll && (
            <p className="text-sm text-muted-foreground">
              Se llegó a los {MAX_PICKED_PRODUCTS} productos que entran en
              una tanda: imprimí estos y seguí con el resto.
            </p>
          )}
          {scanProblem && (
            <p role="alert" className="text-sm text-destructive">
              {scanProblem}
            </p>
          )}
          {searching && visible !== undefined && visible.length >= SEARCH_LIMIT && (
            <p className="text-sm text-muted-foreground">
              Se muestran los primeros {SEARCH_LIMIT} resultados; afiná la
              búsqueda para ver el resto.
            </p>
          )}
          {loading ? (
            <QueryPending
              queries={[productsQuery, search]}
              message="No se pudieron cargar las etiquetas."
            />
          ) : !hasProducts ? (
            <p className="text-sm text-muted-foreground">
              Todavía no hay productos. Cargalos desde el catálogo.
            </p>
          ) : visible.length === 0 ? (
            <p className="text-sm text-muted-foreground">{emptyMessage}</p>
          ) : (
            <ProductTable
              products={visible}
              copies={copies}
              pickedAll={pickedAll}
              onCountChange={setCopyCount}
            />
          )}
          {loadingMore && visible !== undefined && (
            <p className="text-sm text-muted-foreground">Cargando…</p>
          )}
        </CardContent>
      </Card>
      {pages.length > 0 && (
        <section className="flex flex-col gap-2 print:contents">
          <h2 className="text-sm font-medium text-muted-foreground print:hidden">
            Vista previa (tamaño real)
          </h2>
          <div className="overflow-auto rounded-lg border bg-muted/40 p-4 print:contents">
            <div className="flex w-max flex-col gap-4 print:contents">
              {pages.map((page, index) => (
                <LabelSheet
                  key={index}
                  page={page}
                  preset={preset}
                  borders={borders}
                  pricePt={pricePt}
                  thousandsDot={thousandsDot}
                  isLast={index === pages.length - 1}
                />
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/** Keeps a click from moving the focus onto the button. */
function keepFocus(event: React.MouseEvent) {
  event.preventDefault();
}

/**
 * The listed products, in a box that scrolls on its own so the preview
 * below stays in reach. The queue can hold a whole imported catalog (tens
 * of thousands of products), so only the rows in view, plus a margin, are
 * mounted; a spacer row above and one below stand in for the rest and
 * keep the scrollbar true to the whole list. The spacers hold a stand-in
 * per product they cover so the browser's find (Ctrl+F) still reaches it.
 */
function ProductTable({
  products,
  copies,
  pickedAll,
  onCountChange,
}: {
  products: Doc<"products">[];
  copies: Map<Id<"products">, Selection>;
  pickedAll: boolean;
  onCountChange: (product: Doc<"products">, count: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: products.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    // Keyed by product, so a measured height follows its row when an
    // edit moves the product to the top.
    getItemKey: (index) => products[index]._id,
    overscan: 10,
  });
  const rows = virtualizer.getVirtualItems();
  const firstMounted = rows.length > 0 ? rows[0].index : 0;
  const afterMounted = rows.length > 0 ? rows[rows.length - 1].index + 1 : 0;
  const spaceBefore = rows.length > 0 ? rows[0].start : 0;
  const spaceAfter =
    rows.length > 0 ? virtualizer.getTotalSize() - rows[rows.length - 1].end : 0;

  /**
   * The product whose stand-in the browser's find just landed on. Its row
   * takes the stand-in's place and the find's mark goes with the stand-in,
   * so the row flashes instead, like a line just added to the cart.
   */
  const [found, setFound] = useState<string>();
  useEffect(() => {
    const container = scrollRef.current;
    if (container === null) return;
    function onBeforeMatch(event: Event) {
      const id = (event.target as HTMLElement).dataset.standIn;
      if (id !== undefined) setFound(id);
    }
    // React has no prop for this event.
    container.addEventListener("beforematch", onBeforeMatch);
    return () => container.removeEventListener("beforematch", onBeforeMatch);
  }, []);

  return (
    <Table
      containerRef={scrollRef}
      containerClassName="max-h-[70vh] overflow-y-auto"
    >
      {/* Every column but the name's has a fixed width: the rows mounted
          change as the list scrolls, and columns sized by their content
          would shift with them. The widths fit prices, and prices per
          kilo, of up to eight digits; the name takes the rest. */}
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead className="w-32 text-right">Etiquetas</TableHead>
          <TableHead>Producto</TableHead>
          <TableHead className="w-40 text-right">Precio</TableHead>
          <TableHead className="w-36 text-right">Contenido</TableHead>
          <TableHead className="w-16 text-right">IVA</TableHead>
          <TableHead className="w-28 text-right">Modificado</TableHead>
        </TableRow>
      </TableHeader>
      {/* Once the flash is over, scrolling back to the row doesn't
          replay it. */}
      <TableBody
        onAnimationEnd={(event) => {
          if (event.animationName === "line-added") setFound(undefined);
        }}
      >
        {spaceBefore > 0 && (
          <SpacerRow height={spaceBefore}>
            <StandIns
              products={products}
              from={0}
              to={firstMounted}
              virtualizer={virtualizer}
            />
          </SpacerRow>
        )}
        {rows.map((row) => {
          const product = products[row.index];
          return (
            <ProductRow
              key={row.key}
              ref={virtualizer.measureElement}
              index={row.index}
              product={product}
              count={copies.get(product._id)?.count ?? 0}
              disabled={pickedAll && !copies.has(product._id)}
              found={product._id === found}
              onCountChange={onCountChange}
            />
          );
        })}
        {spaceAfter > 0 && (
          <SpacerRow height={spaceAfter}>
            <StandIns
              products={products}
              from={afterMounted}
              to={products.length}
              virtualizer={virtualizer}
            />
          </SpacerRow>
        )}
      </TableBody>
    </Table>
  );
}

/**
 * Stands in for the rows not mounted. Its height keeps the scrollbar true
 * even where the stand-ins inside take no room (see hideUntilFound).
 */
function SpacerRow({
  height,
  children,
}: {
  height: number;
  children: React.ReactNode;
}) {
  return (
    <tr aria-hidden style={{ height }}>
      <td colSpan={6} className="p-0">
        {children}
      </td>
    </tr>
  );
}

/**
 * The products from `from` to `to` (not included), as hidden text the
 * browser's find still searches. Each stand-in is as tall as its row, so
 * together they fill the spacer and each sits where its row would: when
 * the find lands on one, the browser reveals it and scrolls there, and
 * the scroll mounts the real row in its place. Split in blocks of fixed
 * bounds so a scroll leaves untouched every block it doesn't reach into;
 * a block's sizes can't change meanwhile, since only mounted rows are
 * measured.
 */
function StandIns({
  products,
  from,
  to,
  virtualizer,
}: {
  products: Doc<"products">[];
  from: number;
  to: number;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
}) {
  const blocks = [];
  for (
    let start = from - (from % STAND_IN_BLOCK);
    start < to;
    start += STAND_IN_BLOCK
  ) {
    blocks.push(
      <StandInBlock
        key={start}
        products={products}
        from={Math.max(start, from)}
        to={Math.min(start + STAND_IN_BLOCK, to)}
        virtualizer={virtualizer}
      />,
    );
  }
  return blocks;
}

type StandInBlockProps = {
  products: Doc<"products">[];
  from: number;
  to: number;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
};

const StandInBlock = memo(function StandInBlock({
  products,
  from,
  to,
  virtualizer,
}: StandInBlockProps) {
  const standIns = [];
  let height = 0;
  for (let index = from; index < to; index++) {
    const product = products[index];
    const size = virtualizer.measurementsCache[index].size;
    height += size;
    standIns.push(
      <div
        key={product._id}
        ref={hideUntilFound}
        data-stand-in={product._id}
        className="overflow-hidden px-2"
        style={{ height: size }}
      >
        {product.name} {product.barcode}
      </div>,
    );
  }
  // Sized and skipped while off-screen, so laying out the table, and
  // finding what's under the mouse, passes over the stand-ins inside: with
  // tens of thousands of them, each scroll frame and click took tenfold.
  // The find still searches a skipped block.
  return (
    <div className="[content-visibility:auto]" style={{ height }}>
      {standIns}
    </div>
  );
}, sameStandIns);

/**
 * Whether a block would render the same stand-ins. Each page of the queue
 * that lands makes a new list that keeps the products already loaded, so
 * the block's own products are compared, not the list: otherwise every
 * block rendered again for each page, and on a slow computer loading a
 * whole catalog took a third longer, in jerks.
 */
function sameStandIns(before: StandInBlockProps, after: StandInBlockProps) {
  if (
    before.from !== after.from ||
    before.to !== after.to ||
    before.virtualizer !== after.virtualizer
  ) {
    return false;
  }
  if (before.products === after.products) return true;
  for (let index = after.from; index < after.to; index++) {
    if (before.products[index] !== after.products[index]) return false;
  }
  return true;
}

/**
 * Hides a stand-in until the browser's find lands on it. React 19 only
 * writes `hidden` as true or false, so the value is set here. A browser
 * without `until-found` reads it as plain `hidden`: the find skips the
 * stand-ins, as it skipped the empty spacers before.
 */
function hideUntilFound(element: HTMLElement | null) {
  element?.setAttribute("hidden", "until-found");
}

/** One product of the list; `index` and `ref` let the virtualizer measure it. */
function ProductRow({
  ref,
  index,
  product,
  count,
  disabled,
  found,
  onCountChange,
}: {
  ref: (row: HTMLTableRowElement | null) => void;
  index: number;
  product: Doc<"products">;
  count: number;
  disabled: boolean;
  /** The browser's find just landed on the product (see ProductTable). */
  found: boolean;
  onCountChange: (product: Doc<"products">, count: number) => void;
}) {
  const content = netContentOf(product);
  return (
    <TableRow
      ref={ref}
      data-index={index}
      className={
        found ? "animate-line-added motion-reduce:animate-none" : undefined
      }
    >
      <TableCell>
        <CopiesStepper
          name={product.name}
          count={count}
          disabled={disabled}
          onChange={(next) => onCountChange(product, next)}
        />
      </TableCell>
      {/* The only column that wraps, so the table never outgrows the card
          whatever the name's length; wrap-anywhere lets a long unbroken
          name or code break too, and lets the column shrink to fit. */}
      <TableCell className="whitespace-normal wrap-anywhere">
        <div className="font-medium">{product.name}</div>
        <div className="font-mono text-xs text-muted-foreground">
          {product.barcode}
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <div>{catalogPriceText(product)}</div>
        {!sellsByScaleLabel(product) && (
          <div className="text-xs text-muted-foreground">
            sin IVA{" "}
            {formatCents(
              netFromGrossCents(product.unitPriceCents, product.ivaRateId),
            )}
          </div>
        )}
      </TableCell>
      {/* Content and date take two lines, like the name and the price,
          so their columns stay narrow. */}
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {content === undefined ? (
          "—"
        ) : (
          <>
            <div>{formatNetContent(content)}</div>
            {!sellsByScaleLabel(product) && (
              <div className="text-xs">
                {referencePrice(product.unitPriceCents, content)}
              </div>
            )}
          </>
        )}
      </TableCell>
      <TableCell className="text-right text-muted-foreground">
        {ivaRateLabel(product.ivaRateId)}
      </TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {product.labelChangedAt === undefined ? (
          "—"
        ) : (
          <>
            <div>{formatIsoDate(toIsoDate(product.labelChangedAt))}</div>
            <div className="text-xs">{formatTime(product.labelChangedAt)}</div>
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * How many labels of one product to print. A product not picked shows a
 * single "+" that picks it at one label; from there "−"/"+" step the count
 * and the number in between can be typed for a big run. "−" at one (or
 * clearing the number) drops the product from the picks. The "+" sits in
 * the same spot in both states, so a second click adds a second label
 * instead of landing on "−". The buttons leave the focus where it was, so
 * after a click the next scan still lands in the search field instead of
 * pressing the button again with the scanner's Enter.
 */
function CopiesStepper({
  name,
  count,
  disabled,
  onChange,
}: {
  name: string;
  /** Labels picked; 0 when the product isn't picked. */
  count: number;
  /** No more products fit in the round (a picked one can still change). */
  disabled: boolean;
  onChange: (count: number) => void;
}) {
  // What's in the box, which may lag `count` while a number is being typed
  // (an empty box mid-edit keeps the pick until the box loses focus).
  const [draft, setDraft] = useState(String(count));
  const [seen, setSeen] = useState(count);
  if (count !== seen) {
    setSeen(count);
    setDraft(String(count));
  }

  function onDraftChange(raw: string) {
    setDraft(raw);
    const value = Number(raw);
    if (raw.trim() !== "" && Number.isInteger(value) && value > 0) {
      onChange(value);
    }
  }

  function onBlur() {
    const value = Number(draft);
    if (draft.trim() === "" || !Number.isInteger(value) || value <= 0) {
      onChange(0);
    } else {
      setDraft(String(count)); // Normalizes "007" or a clamped number.
    }
  }

  if (count === 0) {
    return (
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          aria-label={`Agregar etiqueta de ${name}`}
          disabled={disabled}
          onMouseDown={keepFocus}
          onClick={() => onChange(1)}
        >
          <Plus />
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        aria-label={`Una etiqueta menos de ${name}`}
        onMouseDown={keepFocus}
        onClick={() => onChange(count - 1)}
      >
        <Minus />
      </Button>
      <Input
        className="h-6 w-12 px-1 text-center text-sm tabular-nums"
        inputMode="numeric"
        aria-label={`Etiquetas de ${name}`}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onBlur={onBlur}
      />
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        aria-label={`Una etiqueta más de ${name}`}
        disabled={count >= MAX_COPIES}
        onMouseDown={keepFocus}
        onClick={() => onChange(count + 1)}
      >
        <Plus />
      </Button>
    </div>
  );
}

/**
 * The width and height of a custom label, in millimetres. The boxes hold
 * what's being typed; the sheet takes a size as soon as both numbers read
 * as one it can print and keeps the last good one meanwhile, with the
 * reason next to the boxes in place of the cells per sheet.
 */
function CustomSizeFields({
  size,
  onChange,
}: {
  size: CustomLabelSize;
  onChange: (size: CustomLabelSize) => void;
}) {
  const [width, setWidth] = useState(() => formatMm(size.widthMm));
  const [height, setHeight] = useState(() => formatMm(size.heightMm));

  const draft = { widthMm: parseMm(width), heightMm: parseMm(height) };
  const problem =
    draft.widthMm === undefined || draft.heightMm === undefined
      ? "Escribí el ancho y el alto en milímetros."
      : customSizeProblem({ widthMm: draft.widthMm, heightMm: draft.heightMm });

  /** Keeps what's typed and hands the sheet the size once both boxes read as one. */
  function onDraftChange(nextWidth: string, nextHeight: string) {
    setWidth(nextWidth);
    setHeight(nextHeight);
    const widthMm = parseMm(nextWidth);
    const heightMm = parseMm(nextHeight);
    if (widthMm === undefined || heightMm === undefined) return;
    const next = { widthMm, heightMm };
    if (isValidCustomSize(next)) onChange(next);
  }

  const perSheet = customSheetPreset(size);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Input
        className="w-20 text-right tabular-nums"
        inputMode="decimal"
        aria-label="Ancho de la etiqueta en milímetros"
        aria-invalid={problem !== undefined}
        value={width}
        onChange={(event) => onDraftChange(event.target.value, height)}
      />
      <span aria-hidden="true">×</span>
      <Input
        className="w-20 text-right tabular-nums"
        inputMode="decimal"
        aria-label="Alto de la etiqueta en milímetros"
        aria-invalid={problem !== undefined}
        value={height}
        onChange={(event) => onDraftChange(width, event.target.value)}
      />
      <span className="text-muted-foreground">
        mm ·{" "}
        {problem === undefined ? (
          formatSheetGrid(perSheet)
        ) : (
          <span className="text-destructive">{problem}</span>
        )}
      </span>
    </div>
  );
}

/**
 * The price's type size, in points; empty for the automatic one, the
 * largest the label holds. Like CustomSizeFields, the box holds what's
 * typed and the labels take a size as soon as it reads as one, keeping the
 * last good one meanwhile. A price too wide for the label at that size
 * still shrinks to fit, so the size is the most a price prints at.
 */
function PricePtField({
  pricePt,
  onChange,
}: {
  pricePt: number | undefined;
  onChange: (pt: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(() =>
    pricePt === undefined ? "" : formatPricePt(pricePt),
  );
  const id = useId();
  const problemId = useId();

  const entry = readPricePt(draft);

  function onDraftChange(next: string) {
    setDraft(next);
    const nextEntry = readPricePt(next);
    if (nextEntry.ok) onChange(nextEntry.pt);
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor={id}>Tamaño del precio</label>
      <Input
        id={id}
        className="w-20 text-right tabular-nums"
        inputMode="decimal"
        placeholder="Auto"
        title="Vacío: el más grande que entra en la etiqueta"
        aria-invalid={!entry.ok}
        aria-describedby={entry.ok ? undefined : problemId}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
      />
      <span className="text-muted-foreground">
        pt
        {!entry.ok && (
          <>
            {" · "}
            <span id={problemId} className="text-destructive">
              {entry.problem}
            </span>
          </>
        )}
      </span>
    </div>
  );
}

/** One A4 page: a mm-exact grid so the cells land on the sticker positions. */
function LabelSheet({
  page,
  preset,
  borders,
  pricePt,
  thousandsDot,
  isLast,
}: {
  page: Doc<"products">[];
  preset: SheetPreset;
  borders: boolean;
  pricePt: number | undefined;
  thousandsDot: boolean;
  isLast: boolean;
}) {
  return (
    <div
      className="label-sheet grid content-start justify-start bg-white text-black shadow-sm print:shadow-none"
      style={{
        width: "210mm",
        height: "297mm",
        padding: `${preset.marginYMm}mm ${preset.marginXMm}mm`,
        gridTemplateColumns: `repeat(${preset.cols}, ${preset.labelWidthMm}mm)`,
        gridAutoRows: `${preset.labelHeightMm}mm`,
        columnGap: `${preset.gapXMm}mm`,
        rowGap: `${preset.gapYMm}mm`,
        breakAfter: isLast ? "auto" : "page",
      }}
    >
      {page.map((product, index) => (
        <ProductLabel
          key={index}
          product={product}
          preset={preset}
          insets={labelSafeInsets(preset, index)}
          border={borders}
          pricePt={pricePt}
          thousandsDot={thousandsDot}
        />
      ))}
    </div>
  );
}

/**
 * One shelf label, top to bottom: name (in capitals), the content and the
 * price per reference unit when the product has a content, the final price
 * (whole pesos, no ",00") as large as the cell allows, the price without
 * taxes and a thin barcode with its digits. The price is what the customer
 * reads from the aisle, so everything else stays small (see labelLayout);
 * the cashier can set its size lower (`pricePt`) and drop its thousands
 * dot (`thousandsDot`).
 * An article without a price (sellsByScaleLabel) gets its name alone, as
 * large as the cell allows: the scale's own label brings the price, the
 * weight and the code the register reads.
 */
function ProductLabel({
  product,
  preset,
  insets,
  border,
  pricePt,
  thousandsDot,
}: {
  product: Doc<"products">;
  preset: SheetPreset;
  /** Extra padding that keeps the text out of the printer's margin. */
  insets: LabelInsets;
  /** Draw a thin cut guide around the cell (for plain, non-adhesive paper). */
  border: boolean;
  /** The price's size in points; undefined for the largest that fits. */
  pricePt: number | undefined;
  /** Print the price as "5.900" rather than "5900". */
  thousandsDot: boolean;
}) {
  return (
    <div
      className="flex flex-col items-center overflow-hidden text-center"
      style={{
        breakInside: "avoid",
        padding: [
          LABEL_PADDING_Y_MM + insets.topMm,
          LABEL_PADDING_X_MM + insets.rightMm,
          LABEL_PADDING_Y_MM + insets.bottomMm,
          LABEL_PADDING_X_MM + insets.leftMm,
        ]
          .map((mm) => `${mm}mm`)
          .join(" "),
        /* An inset outline, not a border: the guide sits inside the
           mm-exact cell, so adjacent guides meet on the cut line, and it
           takes no room from the lines labelLayout sized to the cell. */
        ...(border
          ? { outline: "0.2mm solid #a3a3a3", outlineOffset: "-0.2mm" }
          : {}),
      }}
    >
      {sellsByScaleLabel(product) ? (
        <div
          className="flex min-h-0 w-full flex-1 items-center justify-center font-sans font-bold leading-tight uppercase wrap-anywhere"
          style={{ fontSize: `${nameOnlyLabelPt(preset, product.name)}pt` }}
        >
          {product.name}
        </div>
      ) : (
        <PricedLabelLines
          product={product}
          preset={preset}
          pricePt={pricePt}
          thousandsDot={thousandsDot}
        />
      )}
    </div>
  );
}

/** The lines of a label with a price, as ProductLabel lists them. */
function PricedLabelLines({
  product,
  preset,
  pricePt,
  thousandsDot,
}: {
  product: Doc<"products">;
  preset: SheetPreset;
  pricePt: number | undefined;
  thousandsDot: boolean;
}) {
  const priceText = labelPriceText(product.unitPriceCents, thousandsDot);
  const layout = labelLayout(preset, priceText, pricePt);
  const net = netFromGrossCents(product.unitPriceCents, product.ivaRateId);
  const content = contentSummary(product);
  return (
    <>
      <div
        className="w-full truncate leading-tight uppercase"
        style={{ fontSize: `${layout.namePt}pt` }}
      >
        {product.name}
      </div>
      {content !== undefined && (
        <div
          className="w-full truncate leading-tight"
          style={{ fontSize: `${layout.detailPt}pt` }}
        >
          {content}
        </div>
      )}
      <div
        className="label-price flex min-h-0 w-full flex-1 items-center justify-center font-black leading-none whitespace-nowrap"
        style={{ fontSize: `${layout.pricePt}pt` }}
      >
        {/* The sign and the digits share a baseline, whatever the free
            height around them: this inner box is what the outer one
            centres, so the sign never drifts to the cell's bottom. */}
        <span className="inline-flex items-baseline gap-[0.1em]">
          <span
            className="font-bold"
            style={{ fontSize: `${PRICE_SIGN_SCALE}em` }}
          >
            $
          </span>
          <span>{priceText}</span>
        </span>
      </div>
      <div
        className="w-full truncate leading-tight"
        style={{ fontSize: `${layout.detailPt}pt` }}
      >
        Precio sin impuestos {formatCents(net)}
      </div>
      <BarcodeSvg
        value={product.barcode}
        heightMm={layout.barcodeHeightMm}
      />
      <div
        className="w-full truncate font-mono leading-tight"
        style={{ fontSize: `${layout.codePt}pt` }}
      >
        {product.barcode}
      </div>
    </>
  );
}

/**
 * One module (the narrowest bar) in millimetres. 0.33 mm is GS1's nominal
 * (100%) EAN-13 magnification. With its quiet zones an EAN-13 is 113
 * modules ≈ 37,3 mm; in the 65-label sheet's 38,1 mm cells (34,1 mm inside
 * the padding) `max-w-full` shrinks it to ≈ 0,30 mm modules — 91%, still
 * above GS1's 80% floor. Longer Code 128 symbols shrink the same way.
 */
const BAR_MODULE_MM = 0.33;

/**
 * Renders the barcode as plain SVG rects from the encoder's module string.
 * The quiet zones are part of the drawing (a white margin on each side), so
 * they scale with the bars and can't be eaten by a cut guide or the cell
 * edge. If the code can't be encoded, the strip stays empty (at its height,
 * so the layout holds) and the digits ProductLabel prints under it are the
 * fallback, so the sheet still prints.
 */
function BarcodeSvg({ value, heightMm }: { value: string; heightMm: number }) {
  const modules = barcodeModules(value);
  if (!modules) {
    return (
      <div
        aria-hidden="true"
        className="w-full"
        style={{ height: `${heightMm}mm` }}
      />
    );
  }
  const quiet = quietZoneModules(barcodeFormat(value));
  const totalModules = quiet.left + modules.length + quiet.right;
  const bars: { x: number; width: number }[] = [];
  for (let x = 0; x < modules.length; x++) {
    if (modules[x] === "1") {
      const start = x;
      while (modules[x + 1] === "1") x++;
      bars.push({ x: quiet.left + start, width: x - start + 1 });
    }
  }
  return (
    <svg
      viewBox={`0 0 ${totalModules} 10`}
      preserveAspectRatio="none"
      className="max-w-full"
      style={{
        width: `${totalModules * BAR_MODULE_MM}mm`,
        height: `${heightMm}mm`,
      }}
      role="img"
      aria-label={`Código de barras ${value}`}
    >
      <rect x={0} y={0} width={totalModules} height={10} fill="white" />
      {bars.map((bar) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={0}
          width={bar.width}
          height={10}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
