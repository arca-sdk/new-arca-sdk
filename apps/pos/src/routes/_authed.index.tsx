import { useEffect, useRef, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated, useConvex } from "convex/react";
import {
  Minus,
  PencilLine,
  Plus,
  Redo2,
  ScanBarcode,
  Search,
  Trash2,
  Undo2,
} from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Field, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { InvoiceClassSelector } from "@arca-sdk/ui/components/invoice-class-selector";
import { ReceptorFields } from "@arca-sdk/ui/components/receptor-fields";
import { Separator } from "@arca-sdk/ui/components/separator";
import {
  CART_HOTKEYS,
  EDIT_HOTKEYS,
  INVOICE_HOTKEYS,
  useHotkey,
  useHotkeyLabel,
} from "@arca-sdk/ui/lib/hotkeys";
import { useHistoryState } from "@arca-sdk/ui/lib/history";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import { cn } from "@arca-sdk/ui/lib/utils";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildFacturaTicket,
  buildSaleTicket,
  type BusinessInfo,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  addCustomLine,
  addScan,
  removeLine,
  setQuantity,
  type CartLine,
  type CustomItem,
  type ScannedProduct,
} from "#/lib/cart.ts";
import {
  availableInvoiceClasses,
  cartTotals,
  classAAuthorizationHint,
  DEFAULT_IVA_RATE_ID,
  discountedLineTotalCents,
  discountLabel,
  invoiceClassLabel,
  isFacturaAFamily,
  isValidDiscountPercent,
  IVA_RATES,
  ivaRateLabel,
  listLineTotalCents,
  PAYMENT_METHODS,
  paymentMethodLabel,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
  type IssuerIvaCondition,
  type PaymentMethod,
} from "@arca-sdk/core/invoice";
import { settingsQueryOptions } from "#/lib/queries";
import { resolveScan, scanLookup, scannedLine } from "#/lib/barcodes";
import { useCatalogIndex, type CatalogEntry } from "#/lib/catalog-index.ts";
import { requestErrorMessage, withTimeout } from "#/lib/connection.ts";
import { ProductSearchPalette } from "#/components/product-search-palette.tsx";
import { useScanner } from "#/lib/use-scanner.ts";
import type { Department } from "#/lib/departments.ts";
import { parseScanEntry, scannedQuantity } from "#/lib/entry.ts";
import {
  formatCents,
  formatVoucher,
  formatYyyymmdd,
  localUtcOffsetMinutes,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import {
  createInvoice,
  createSale,
  type CartRequestItem,
  type CreateInvoiceResult,
  type CreateSaleResult,
  type SettingsView,
} from "#/server/functions";

export const Route = createFileRoute("/_authed/")({ component: Home });

/**
 * How long a scan may wait on the server while the register's catalog copy
 * is still loading (the only time a scan needs the network). Long enough
 * for a slow link, short enough that the cashier is told the code did not
 * go in before they assume the register froze and scan it again.
 */
const SCAN_LOOKUP_TIMEOUT_MS = 5000;

/**
 * The last add to the ticket. It has no line key on purpose: a scan and a
 * manual item both leave the line they touched at the end of the ticket, and
 * every other edit clears this, so "the last row" is always the right one,
 * even when a queued scan lands after a manual item was typed.
 */
interface LastAdded {
  /** Units that add put on the line (1 per scan; as typed for a manual item). */
  added: number;
  /** Grows per add, so a re-scan of the same product plays the flash again. */
  seq: number;
}

type ConfiguredSettings = Extract<SettingsView, { configured: true }>;

function Home() {
  const { data: settings } = useQuery(settingsQueryOptions);

  if (!settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  if (!settings.configured) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Falta configurar ARCA</CardTitle>
          <CardDescription>
            Antes de facturar hay que cargar el CUIT, el punto de venta, el
            certificado y la clave privada.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button render={<Link to="/settings" />}>Ir a Configuración</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    /* The catalog query needs the Clerk identity on the Convex socket. */
    <Authenticated>
      {/* Keyed so the class state resets when the issuer settings change
          (e.g. plain A → A con leyenda). */}
      <PosTicket
        key={`${settings.issuerIvaCondition}:${settings.facturaALeyenda}`}
        settings={settings}
      />
    </Authenticated>
  );
}

function PosTicket({ settings }: { settings: ConfiguredSettings }) {
  const issuerCondition: IssuerIvaCondition = settings.issuerIvaCondition;
  // The rate only reaches ARCA on A/B; a Monotributista's C has no IVA
  // breakdown, so a manual line carries one only for a Responsable Inscripto.
  const withIvaRate = issuerCondition === "responsable_inscripto";
  const classes = availableInvoiceClasses(
    issuerCondition,
    settings.facturaALeyenda,
  );
  const convex = useConvex();
  const { data: hasProducts } = useQuery(
    convexQuery(api.products.hasProducts, {}),
  );
  const { data: scaleTemplates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  // Department keys (Configuración → Teclas de departamento); none while
  // loading, so a key typed before they arrive goes to the lookup and says
  // "not found" instead of adding a line with the wrong description.
  const { data: departments = EMPTY_DEPARTMENTS } = useQuery(
    convexQuery(api.settings.getDepartments, {}),
  );
  // Every cart edit (scan, ±1, remove) is one undo step; billing the cart
  // resets the history so nothing can be walked back past a recorded sale.
  const cart = useHistoryState<CartLine[]>([]);
  const lines = cart.value;
  const setLines = cart.set;
  /** What the scanner or the cashier typed: a barcode (or a PLU). */
  const [query, setQuery] = useState("");
  /** Whether the product search (F3) is open. */
  const [searchOpen, setSearchOpen] = useState(false);
  /** Loaded on mount so the search answers at once when F3 is pressed. */
  const catalog = useCatalogIndex();
  /** Barcode lookups in flight; scans may overlap, so a count, not a flag. */
  const [pendingScans, setPendingScans] = useState(0);
  /** The lookup chain: each scan waits for the previous one (see addByCode). */
  const scanQueue = useRef<Promise<void>>(Promise.resolve());
  const [scanError, setScanError] = useState<string | undefined>();
  /** Drives the row flash and the status line under the scan field. */
  const [lastAdded, setLastAdded] = useState<LastAdded | undefined>();
  const addSeq = useRef(0);
  /** Whether the form for an item outside the catalog is open. */
  const [customOpen, setCustomOpen] = useState(false);
  /** A price typed in the scan field when F2 was pressed; the form starts with it. */
  const [customInitialPrice, setCustomInitialPrice] = useState("");
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  const [saleResult, setSaleResult] = useState<CreateSaleResult | undefined>();
  /** Whether the approved invoice or recorded sale goes straight to print. */
  const [printRequested, setPrintRequested] = useState(false);
  /* classes[0] is the issuer's default: C for Monotributo, B for RI. */
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass>(classes[0]!);
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  /** Whole-ticket discount (e.g. cash payment) as typed, e.g. "10". */
  const [globalDiscount, setGlobalDiscount] = useState("");
  /**
   * How this ticket is paid. Only the reports use it (ARCA never sees it);
   * cash is the default because it is what most tickets are, so the cashier
   * only touches it for a card or a transfer.
   */
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const inputRef = useRef<HTMLInputElement>(null);
  /**
   * The item list scrolls on its own so the total never leaves the screen.
   * Every scan moves its line to the end of the cart, so following the last
   * row keeps the item just scanned in view.
   */
  const lastRowRef = useRef<HTMLTableRowElement>(null);
  const lastLine = lines.at(-1);
  const lastLineKey = lastLine && `${lastLine.barcode}:${lastLine.quantity}`;
  useEffect(() => {
    if (lastLineKey !== undefined) {
      lastRowRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [lastLineKey]);
  const createHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.create);
  const printHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.createAndPrint);
  const saleHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.sale);
  const salePrintHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.saleAndPrint);
  const undoHotkeyLabel = useHotkeyLabel(EDIT_HOTKEYS.undo);
  const redoHotkeyLabel = useHotkeyLabel(EDIT_HOTKEYS.redo);
  const customHotkeyLabel = useHotkeyLabel(CART_HOTKEYS.customItem);
  const searchHotkeyLabel = useHotkeyLabel(CART_HOTKEYS.search);

  const globalDiscountPercent = (() => {
    if (globalDiscount.trim() === "") return undefined;
    const percent = Number(globalDiscount.trim());
    return isValidDiscountPercent(percent) ? percent : undefined;
  })();
  const globalDiscountInvalid =
    globalDiscount.trim() !== "" && globalDiscountPercent === undefined;
  const totals = cartTotals(lines, globalDiscountPercent);

  // Idempotency keys, one per pending request. The factura's covers the
  // fiscal fields too — class and receiver — so a retry can never replay a
  // factura recorded for other fiscal data; the sale has none of those. The
  // payment method is deliberately not part of either: it is not fiscal,
  // and changing it after a lost response must replay the recorded ticket
  // rather than emit a second one.
  const invoiceOperation = useOperationId([
    lines,
    globalDiscountPercent,
    invoiceClass,
    receptorCuit,
    receptorCondicionIVAId,
    receptorDoc,
  ]);
  const saleOperation = useOperationId([lines, globalDiscountPercent]);

  const mutation = useMutation({
    mutationFn: ({
      items,
      operationId,
    }: {
      items: CartRequestItem[];
      print: boolean;
      operationId: string;
    }) =>
      createInvoice({
        data: {
          items,
          invoiceClass,
          globalDiscountPercent,
          paymentMethod,
          operationId,
          // The rollup day is the register's local day, not the server's.
          utcOffsetMinutes: localUtcOffsetMinutes(),
          receptorCuit: isFacturaAFamily(invoiceClass)
            ? receptorCuit.trim()
            : undefined,
          receptorCondicionIVAId: isFacturaAFamily(invoiceClass)
            ? Number(receptorCondicionIVAId)
            : undefined,
          receptorDoc:
            invoiceClass === "B" && receptorDoc.trim() !== ""
              ? receptorDoc.trim()
              : undefined,
        },
      }),
    onSuccess: (invoice, { print }) => {
      setResult(invoice);
      setPrintRequested(print);
      if (invoice.status === "approved") {
        invoiceOperation.clear();
        cart.reset([]);
        setReceptorCuit("");
        setReceptorDoc("");
        // The global discount and the payment method are per ticket (they
        // depend on how this customer pays), so neither carries over.
        setGlobalDiscount("");
        setPaymentMethod("cash");
      }
    },
    onSettled: () => inputRef.current?.focus(),
  });

  // The non-fiscal path: same cart, no ARCA, optionally straight to the
  // printer.
  const saleMutation = useMutation({
    mutationFn: ({
      items,
      operationId,
    }: {
      items: CartRequestItem[];
      print: boolean;
      operationId: string;
    }) =>
      createSale({
        data: {
          items,
          globalDiscountPercent,
          paymentMethod,
          operationId,
          utcOffsetMinutes: localUtcOffsetMinutes(),
        },
      }),
    onSuccess: (sale, { print }) => {
      setSaleResult(sale);
      setPrintRequested(print);
      cart.reset([]);
      setGlobalDiscount("");
      setPaymentMethod("cash");
      saleOperation.clear();
    },
    onSettled: () => inputRef.current?.focus(),
  });

  /** The A family needs an identified receiver before the button enables. */
  const receptorReady =
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;

  function clearQuery() {
    setQuery("");
    inputRef.current?.focus();
  }

  /**
   * Each scan tries the handful of barcodes the code could be stored under
   * (as scanned, padded, unpadded, or the header + PLU of a scale label)
   * against the register's copy of the catalog, so a line lands at once and
   * without the network. Only while that copy is still loading does the
   * lookup go to Convex, and then with a deadline: a query behind a dead
   * socket would otherwise wait in silence and land the line minutes later,
   * after the cashier has re-scanned it. A name hit goes through here too. `quantity` is the `3*` the
   * cashier may type before a code, or before a scan.
   */
  function addByCode(code: string, quantity = 1): Promise<void> {
    // A cart being billed must not change under the request; a lookup in
    // flight likewise keeps billing disabled (see busy) until it lands.
    if (mutation.isPending || saleMutation.isPending) return Promise.resolve();
    setPendingScans((count) => count + 1);
    // Lookups run one after another, so two quick scans reach the cart in
    // the order they were read and the feedback is always the latest one's.
    const next = scanQueue.current
      .then(() => lookupAndAdd(code, quantity))
      .finally(() => setPendingScans((count) => count - 1));
    scanQueue.current = next.catch(() => {});
    return next;
  }

  async function lookupAndAdd(code: string, quantity: number) {
    const templates = scaleTemplates ?? [];
    let line: ScannedProduct;
    try {
      const { barcodes } = scanLookup(code, templates);
      const products = catalog.products;
      const found = products
        ? barcodes.flatMap((barcode) => products.get(barcode) ?? [])
        : await withTimeout(
            convex.query(api.products.productsByBarcodes, { barcodes }),
            SCAN_LOOKUP_TIMEOUT_MS,
            "sin conexión con el servidor. Cuando vuelva, escanealo de nuevo.",
          );
      const resolved = resolveScan(code, templates, found);
      if (!resolved) {
        setScanError(`Código no encontrado en el catálogo: ${code}`);
        return;
      }
      line = scannedLine(code, resolved.product, resolved.scale);
    } catch (error) {
      setScanError(`No se pudo agregar ${code}: ${(error as Error).message}`);
      return;
    }
    setLines((current) => addScan(current, line, quantity));
    noteAdded(quantity);
    startNewTicketView();
  }

  /** Points the feedback (row flash, status line) at the last row. */
  function noteAdded(added: number) {
    setScanError(undefined);
    setLastAdded({ added, seq: (addSeq.current += 1) });
  }

  /**
   * A correction by hand (±1, remove, undo, redo) is not an add: the row
   * stops flashing and the status line no longer claims units were added.
   */
  function editLines(update: (current: CartLine[]) => CartLine[]) {
    setLastAdded(undefined);
    setLines(update);
  }

  function undo() {
    setLastAdded(undefined);
    cart.undo();
  }

  function redo() {
    setLastAdded(undefined);
    cart.redo();
  }

  /** A new line starts a new ticket view; drop the previous result. */
  function startNewTicketView() {
    setResult(undefined);
    setSaleResult(undefined);
    mutation.reset();
    saleMutation.reset();
  }

  /**
   * An item that is not in the catalog, typed by hand (name + price) or as
   * a department key. Like addByCode, it leaves a cart being billed alone:
   * a line added under the request would be missing from the receipt and
   * wiped with the cart when the request lands.
   */
  function handleCustomItem(item: CustomItem) {
    if (mutation.isPending || saleMutation.isPending) return;
    setLines((current) => addCustomLine(current, item));
    noteAdded(item.quantity);
    startNewTicketView();
    setCustomOpen(false);
    inputRef.current?.focus();
  }

  /**
   * Opens the manual item form. A price already typed in the scan field
   * (the cashier started with the number, then reached for F2) is carried
   * over, so nothing typed is lost.
   */
  function openCustomItem() {
    const typed = query.trim();
    const carried = parsePriceToCents(typed) !== undefined ? typed : "";
    setCustomInitialPrice(carried);
    if (carried) setQuery("");
    setCustomOpen(true);
  }

  function toggleCustomItem() {
    if (customOpen) closeCustomItem();
    else openCustomItem();
  }

  function closeCustomItem() {
    setCustomOpen(false);
    inputRef.current?.focus();
  }

  /**
   * Enter means "this is a code": a PLU or an internal code the cashier
   * typed (a scanner's Enter is taken by useScanner before it gets here).
   * The one exception is a department key, letters + price (`a1500`): an
   * item without a code, added on the spot with the department's name.
   * Either may take a quantity in front (`3*1234`, `3*a1500`), the
   * register's "×" key. The field never guesses a name: an unknown code
   * says so instead of adding the closest-sounding product. Names are
   * looked up in the search (F3).
   */
  async function handleScan(event: React.FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    clearQuery();
    const entry = parseScanEntry(text, departments);
    if (entry.kind === "department") {
      handleCustomItem({
        name: entry.department.name,
        unitPriceCents: entry.unitPriceCents,
        quantity: entry.quantity,
        ivaRateId: withIvaRate
          ? (entry.department.ivaRateId ?? DEFAULT_IVA_RATE_ID)
          : undefined,
      });
      return;
    }
    await addByCode(entry.code, entry.quantity);
  }

  function handleQueryKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") clearQuery();
  }

  /** A row chosen in the search: priced by the same lookup as a scan. */
  function handleSearchPick(entry: CatalogEntry) {
    setSearchOpen(false);
    void addByCode(entry.barcode);
  }

  const busy =
    mutation.isPending || saleMutation.isPending || pendingScans > 0;
  const canInvoice =
    lines.length > 0 && receptorReady && !globalDiscountInvalid && !busy;
  // A sale without invoice needs no receiver, only a non-empty cart.
  const canSell = lines.length > 0 && !globalDiscountInvalid && !busy;

  // Catalog lines travel as code + count (the server prices them); custom
  // lines travel with the name and price the cashier typed.
  const cartItems = (): CartRequestItem[] =>
    lines.map((line) =>
      line.custom
        ? {
            kind: "custom",
            name: line.name,
            unitPriceCents: line.unitPriceCents,
            quantity: line.quantity,
            ivaRateId: line.ivaRateId,
          }
        : { kind: "product", barcode: line.barcode, quantity: line.quantity },
    );

  function handleInvoice(print: boolean) {
    if (!canInvoice) return;
    setResult(undefined);
    setSaleResult(undefined);
    saleMutation.reset();
    // Same key on a retry, so a factura already authorized for this cart is
    // returned rather than emitted twice.
    mutation.mutate({
      items: cartItems(),
      print,
      operationId: invoiceOperation.acquire(),
    });
  }

  function handleSale(print: boolean) {
    if (!canSell) return;
    setResult(undefined);
    setSaleResult(undefined);
    mutation.reset();
    // One key per cart: a retry after a lost response reuses it, so the
    // server can hand back the sale it already recorded instead of a second
    // one (and a second stock decrement).
    saleMutation.mutate({
      items: cartItems(),
      print,
      operationId: saleOperation.acquire(),
    });
  }

  // Enter belongs to the scanner, so every billing action lives on a chord.
  // None of them answers from inside the product search: a chord meant for
  // the modal must not bill the ticket behind it.
  const billingHotkeys = !searchOpen;
  useHotkey(
    INVOICE_HOTKEYS.create,
    () => handleInvoice(false),
    canInvoice && billingHotkeys,
  );
  useHotkey(
    INVOICE_HOTKEYS.createAndPrint,
    () => handleInvoice(true),
    canInvoice && billingHotkeys,
  );
  useHotkey(
    INVOICE_HOTKEYS.sale,
    () => handleSale(false),
    canSell && billingHotkeys,
  );
  useHotkey(
    INVOICE_HOTKEYS.saleAndPrint,
    () => handleSale(true),
    canSell && billingHotkeys,
  );
  // Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) walk the cart back and forward, unless
  // the cashier is editing text in a field, where they keep their native
  // meaning.
  const editing = { yieldToTextEditing: true };
  useHotkey(EDIT_HOTKEYS.undo, undo, cart.canUndo && !busy, editing);
  useHotkey(EDIT_HOTKEYS.redo, redo, cart.canRedo && !busy, editing);
  useHotkey(EDIT_HOTKEYS.redoAlt, redo, cart.canRedo && !busy, editing);

  /** The row the feedback points at (see LastAdded). */
  const addedLine = lastAdded ? lines.at(-1) : undefined;
  // The search is a modal, so the manual item form does not open behind it.
  useHotkey(
    CART_HOTKEYS.customItem,
    openCustomItem,
    !busy && !searchOpen,
  );
  useHotkey(CART_HOTKEYS.search, () => setSearchOpen(true), !busy);
  // A scan reaches the cart from anywhere on the page: the search, the
  // manual item form, the discount field. addByCode queues it behind any
  // lookup in flight and drops it while a ticket is being billed. A `3*`
  // typed in the scan field before the scan is the register's × key: the
  // hook has already taken the scanned characters out of the field, so
  // the prefix is all that is left in it (see scannedQuantity).
  useScanner((code, target) => {
    const quantity = scannedQuantity(target, inputRef.current);
    if (quantity === undefined) {
      void addByCode(code);
      return;
    }
    clearQuery();
    void addByCode(code, quantity);
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <Card className="shrink-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ScanBarcode className="size-4" />
            Escanear producto
          </CardTitle>
          <CardDescription>
            Escaneá el código, o tipealo y <Kbd>Enter</Kbd>. Para buscar por
            nombre, <Kbd>{searchHotkeyLabel}</Kbd>; para un ítem fuera del
            catálogo,{" "}
            {departments[0] ? (
              <>
                tecla de departamento + precio y <Kbd>Enter</Kbd> (ej.{" "}
                <Kbd>{`${departments[0].key}1500`}</Kbd>) o{" "}
                <Kbd>{customHotkeyLabel}</Kbd> para el formulario completo. Una
                cantidad adelante multiplica: <Kbd>3*1234</Kbd>,{" "}
                <Kbd>{`3*${departments[0].key}1500`}</Kbd>.
              </>
            ) : (
              <>
                <Kbd>{customHotkeyLabel}</Kbd>. Una cantidad adelante
                multiplica: <Kbd>3*1234</Kbd>.
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <form onSubmit={handleScan} className="flex gap-2">
            <Input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleQueryKeyDown}
              placeholder="Código de barras (Enter para agregar)"
              autoComplete="off"
              aria-label="Código de barras"
            />
            <Button type="submit">Agregar</Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setSearchOpen(true)}
            >
              <Search />
              Buscar
              <Kbd>{searchHotkeyLabel}</Kbd>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={toggleCustomItem}
              aria-expanded={customOpen}
              aria-controls="custom-item-form"
            >
              <PencilLine />
              Ítem manual
              <Kbd>{customHotkeyLabel}</Kbd>
            </Button>
          </form>
          {departments.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Ítem rápido:{" "}
              {departments.map((department, index) => (
                <span key={department.key}>
                  {index > 0 && " · "}
                  <Kbd>{department.key}</Kbd> {department.name}
                </span>
              ))}
            </p>
          )}
          {scanError ? (
            <p className="text-sm text-destructive">{scanError}</p>
          ) : (
            // Announced even when the ticket is long and its last row has
            // scrolled out of view.
            <p role="status" aria-live="polite" className="min-h-5 text-sm">
              {pendingScans > 0
                ? "Buscando en el catálogo…"
                : lastAdded &&
                  addedLine && (
                    <>
                      Se agregó{" "}
                      {lastAdded.added > 1 && `${lastAdded.added} × `}
                      <span className="font-medium">{addedLine.name}</span>
                      {addedLine.quantity > lastAdded.added && (
                        <span className="text-muted-foreground">
                          {" "}
                          · ahora {addedLine.quantity} en el ticket
                        </span>
                      )}
                    </>
                  )}
            </p>
          )}
          {customOpen && (
            <CustomItemForm
              id="custom-item-form"
              initialPrice={customInitialPrice}
              defaultName={departments[0]?.name ?? DEFAULT_CUSTOM_ITEM_NAME}
              withIvaRate={withIvaRate}
              onAdd={handleCustomItem}
              onCancel={closeCustomItem}
            />
          )}
          {catalog.loading && !catalog.products && hasProducts && (
            <p className="text-sm text-muted-foreground">
              {catalog.error
                ? `No se pudo cargar el catálogo en esta caja (${catalog.error}); reintentando…`
                : "Cargando el catálogo en esta caja… mientras tanto cada lectura consulta al servidor."}
            </p>
          )}
          {hasProducts === false && (
            <p className="text-sm text-muted-foreground">
              El catálogo está vacío.{" "}
              <Link to="/catalog" className="underline underline-offset-4">
                Cargá productos
              </Link>{" "}
              antes de empezar a escanear.
            </p>
          )}
        </CardContent>
      </Card>

      <ProductSearchPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        catalog={catalog}
        onPick={handleSearchPick}
        returnFocusTo={inputRef}
      />

      {/* The card fills the rest of the viewport: the table scrolls inside
          it and the totals and actions stay pinned below. The shared Card
          clips its overflow, which would let a short viewport shrink the
          card and cut the buttons off; overflow-visible keeps the card at
          least as tall as its content so <main> scrolls instead. The table
          gets a fixed basis (h-40) because that is what the card's minimum
          height counts: the list grows into spare room on tall screens and
          keeps this floor on short ones instead of collapsing. */}
      <Card className="flex-1 overflow-visible">
        <CardHeader>
          <CardTitle>Ticket</CardTitle>
          <CardAction className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={!cart.canUndo || busy}
              onClick={undo}
              aria-label="Deshacer el último cambio del ticket"
            >
              <Undo2 />
              Deshacer
              <Kbd>{undoHotkeyLabel}</Kbd>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!cart.canRedo || busy}
              onClick={redo}
              aria-label="Rehacer el cambio deshecho del ticket"
            >
              <Redo2 />
              Rehacer
              <Kbd>{redoHotkeyLabel}</Kbd>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-4">
          {lines.length === 0 ? (
            <p className="flex-1 text-sm text-muted-foreground">
              Todavía no hay productos. Escaneá un código para empezar.
            </p>
          ) : (
            <Table containerClassName="h-40 flex-auto overflow-y-auto">
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow>
                  <TableHead className="w-8 text-right">#</TableHead>
                  <TableHead>Producto</TableHead>
                  <TableHead>Código</TableHead>
                  <TableHead className="text-right">Precio unit.</TableHead>
                  <TableHead className="text-center">Cantidad</TableHead>
                  <TableHead className="text-right">Subtotal</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((line, index) => {
                  const justAdded = line === addedLine;
                  return (
                    // The key changes with each add, so a re-scan of the same
                    // product remounts the row and the flash plays again.
                    <TableRow
                      key={
                        justAdded
                          ? `${line.barcode}#${lastAdded?.seq}`
                          : line.barcode
                      }
                      ref={index === lines.length - 1 ? lastRowRef : undefined}
                      className={cn(
                        justAdded &&
                          "animate-line-added motion-reduce:animate-none",
                      )}
                    >
                      {/* Position on the ticket, so the cashier can point at
                          "line 3" while checking the bag against the screen. */}
                      <TableCell className="text-right tabular-nums text-muted-foreground">
                        {index + 1}
                      </TableCell>
                      <TableCell className="font-medium">
                        {line.name}
                        {line.quantity > 1 && (
                          <Badge
                            variant={justAdded ? "default" : "secondary"}
                            className="ml-2 tabular-nums"
                            aria-hidden
                          >
                            ×{line.quantity}
                          </Badge>
                        )}
                        {line.discount && (
                          <Badge variant="secondary" className="ml-2">
                            {discountLabel(line.discount)}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {line.custom ? (
                          <Badge variant="outline">
                            Manual
                            {line.ivaRateId !== undefined &&
                              withIvaRate &&
                              ` · IVA ${ivaRateLabel(line.ivaRateId)}`}
                          </Badge>
                        ) : (
                          line.barcode
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCents(line.unitPriceCents)}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-center gap-1">
                          <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label={`Restar uno de ${line.name}`}
                            onClick={() =>
                              editLines((current) =>
                                setQuantity(
                                  current,
                                  line.barcode,
                                  line.quantity - 1,
                                ),
                              )
                            }
                          >
                            <Minus />
                          </Button>
                          <span
                            className={cn(
                              "w-8 text-center tabular-nums",
                              justAdded &&
                                "animate-in zoom-in-150 font-semibold duration-300 motion-reduce:animate-none",
                            )}
                          >
                            {line.quantity}
                          </span>
                          <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label={`Sumar uno de ${line.name}`}
                            onClick={() =>
                              editLines((current) =>
                                setQuantity(
                                  current,
                                  line.barcode,
                                  line.quantity + 1,
                                ),
                              )
                            }
                          >
                            <Plus />
                          </Button>
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {discountedLineTotalCents(line) !==
                          listLineTotalCents(line) && (
                          <span className="mr-1.5 text-muted-foreground line-through">
                            {formatCents(listLineTotalCents(line))}
                          </span>
                        )}
                        {formatCents(discountedLineTotalCents(line))}
                        {globalDiscountPercent !== undefined &&
                          line.globalDiscountApplies === false && (
                            <span className="block text-xs text-muted-foreground">
                              sin desc. global
                            </span>
                          )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Quitar ${line.name}`}
                          onClick={() =>
                            editLines((current) =>
                              removeLine(current, line.barcode),
                            )
                          }
                        >
                          <Trash2 />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          <Separator />

          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              {lines.reduce((count, line) => count + line.quantity, 0)}{" "}
              artículo(s)
            </span>
            <div className="flex items-center gap-2">
              <label
                htmlFor="global-discount"
                className="text-sm text-muted-foreground"
              >
                Desc. global % (ej. efectivo)
              </label>
              <Input
                id="global-discount"
                inputMode="numeric"
                autoComplete="off"
                placeholder="0"
                className="w-16 text-right"
                value={globalDiscount}
                onChange={(event) => setGlobalDiscount(event.target.value)}
                aria-invalid={globalDiscountInvalid}
              />
            </div>
          </div>
          {globalDiscountInvalid && (
            <p className="text-right text-sm text-destructive">
              El descuento global debe ser un entero entre 1 y 99.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">Medio de pago</span>
            <div
              role="radiogroup"
              aria-label="Medio de pago"
              className="flex flex-wrap justify-end gap-1"
            >
              {PAYMENT_METHODS.map((method) => (
                <Button
                  key={method}
                  type="button"
                  role="radio"
                  aria-checked={paymentMethod === method}
                  size="sm"
                  variant={paymentMethod === method ? "default" : "outline"}
                  onClick={() => setPaymentMethod(method)}
                >
                  {paymentMethodLabel(method)}
                </Button>
              ))}
            </div>
          </div>

          {(totals.productDiscountCents > 0 ||
            totals.globalDiscountCents > 0) && (
            <div className="flex flex-col gap-1 text-sm text-muted-foreground tabular-nums">
              <div className="flex items-center justify-between">
                <span>Subtotal</span>
                <span>{formatCents(totals.listCents)}</span>
              </div>
              {totals.productDiscountCents > 0 && (
                <div className="flex items-center justify-between">
                  <span>Descuentos por producto</span>
                  <span>−{formatCents(totals.productDiscountCents)}</span>
                </div>
              )}
              {totals.globalDiscountCents > 0 && (
                <div className="flex items-center justify-between">
                  <span>Descuento global ({globalDiscountPercent}%)</span>
                  <span>−{formatCents(totals.globalDiscountCents)}</span>
                </div>
              )}
            </div>
          )}

          <div className="flex items-baseline justify-between gap-4">
            <span className="text-lg text-muted-foreground">Total</span>
            <span className="text-5xl font-bold tabular-nums tracking-tight">
              {formatCents(totals.totalCents)}
            </span>
          </div>

          {classes.length > 1 && (
            <div className="flex flex-col gap-3">
              <InvoiceClassSelector
                classes={classes}
                value={invoiceClass}
                onChange={setInvoiceClass}
                labels={{ ALEY: "Factura A (Operación sujeta a retención)" }}
              />
              <ReceptorFields
                invoiceClass={invoiceClass}
                receptorCuit={receptorCuit}
                onReceptorCuitChange={setReceptorCuit}
                receptorCuitInvalid={receptorCuit !== "" && !receptorReady}
                receptorConditions={RECEPTOR_CONDITIONS_A}
                receptorCondicionIVAId={receptorCondicionIVAId}
                onReceptorCondicionIVAIdChange={setReceptorCondicionIVAId}
                receptorDoc={receptorDoc}
                onReceptorDocChange={setReceptorDoc}
              />
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="lg"
              disabled={!canInvoice}
              onClick={() => handleInvoice(false)}
            >
              {mutation.isPending
                ? "Facturando…"
                : `Facturar (${invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[invoiceClass])})`}
              <Kbd>{createHotkeyLabel}</Kbd>
            </Button>
            <Button
              size="lg"
              variant="outline"
              disabled={!canInvoice}
              onClick={() => handleInvoice(true)}
            >
              Facturar e imprimir
              <Kbd>{printHotkeyLabel}</Kbd>
            </Button>
            <Button
              size="lg"
              variant="secondary"
              disabled={!canSell}
              onClick={() => handleSale(false)}
            >
              {saleMutation.isPending ? "Registrando…" : "Venta sin factura"}
              <Kbd>{saleHotkeyLabel}</Kbd>
            </Button>
            <Button
              size="lg"
              variant="secondary"
              disabled={!canSell}
              onClick={() => handleSale(true)}
            >
              Venta sin factura e imprimir
              <Kbd>{salePrintHotkeyLabel}</Kbd>
            </Button>
          </div>

          {mutation.isError && (
            <p className="text-sm break-words text-destructive">
              {requestErrorMessage(mutation.error)}
            </p>
          )}
          {saleMutation.isError && (
            <p className="text-sm break-words text-destructive">
              {requestErrorMessage(saleMutation.error)}
            </p>
          )}
        </CardContent>
      </Card>

      {result && (
        <InvoiceResult
          result={result}
          settings={settings}
          printOnMount={printRequested}
        />
      )}

      {saleResult && (
        <SaleResult
          sale={saleResult}
          business={businessInfo(settings)}
          printOnMount={printRequested}
        />
      )}
    </div>
  );
}

/**
 * The non-fiscal sale just recorded. With `printOnMount` its ticket prints as
 * soon as it shows; otherwise the print button is there if the customer asks.
 */
function SaleResult({
  sale,
  business,
  printOnMount = false,
}: {
  sale: CreateSaleResult;
  business: BusinessInfo;
  printOnMount?: boolean;
}) {
  const printable: PrintableSale = {
    createdAt: sale.createdAt,
    amount: sale.totalCents / 100,
    items: sale.items.map((item) => ({
      description: item.name,
      quantity: item.quantity,
      totalAmount: item.totalCents / 100,
    })),
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Resultado
          <Badge className="bg-amber-600/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400">
            Sin factura
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p>Venta registrada · {formatCents(sale.totalCents)}</p>
        {sale.discountCents > 0 && (
          <p className="text-muted-foreground">
            Descuento −{formatCents(sale.discountCents)}
            {sale.globalDiscountPercent !== undefined &&
              ` (incluye ${sale.globalDiscountPercent}% global)`}
          </p>
        )}
        <div className="pt-2">
          <PrintTicketButton
            buildTicket={(width) => buildSaleTicket(printable, business, width)}
            showWidthToggle
            printOnMount={printOnMount}
          />
        </div>
        <HistoryHint reprintable />
      </CardContent>
    </Card>
  );
}

/**
 * Where the ticket lives once this card is gone (a reload, the next sale).
 * A rejected attempt is recorded too, but there is nothing to reprint.
 */
function HistoryHint({ reprintable }: { reprintable: boolean }) {
  return (
    <p className="text-xs text-muted-foreground">
      Este resultado desaparece con la próxima venta;{" "}
      {reprintable
        ? "el comprobante queda guardado"
        : "el intento queda registrado"}{" "}
      en{" "}
      <Link to="/history" className="underline underline-offset-4">
        Comprobantes
      </Link>
      {reprintable ? ", donde también se reimprime." : "."}
    </p>
  );
}

const ivaItems = IVA_RATES.map((rate) => ({
  label: rate.label,
  value: String(rate.id),
}));

/** A stable empty list, so a loading query does not re-create it per render. */
const EMPTY_DEPARTMENTS: readonly Department[] = [];

/**
 * The description the manual item form starts with when the shop has no
 * department keys (with keys, it is the first department: a loose "grocery"
 * item whose price the cashier reads off the product). The focus lands on
 * the price, so F2 → price → Enter is the whole gesture.
 */
const DEFAULT_CUSTOM_ITEM_NAME = "Varios";

/**
 * Price (+ quantity, and the IVA rate when it matters) and a description for
 * an item that is not in the catalog: a service, an odd product, a bag.
 * Enter in any field adds it; Escape returns to the scanner. Nothing here is
 * saved to the catalog — a recurring item belongs there, with a code.
 */
function CustomItemForm({
  id,
  initialPrice = "",
  defaultName,
  withIvaRate,
  onAdd,
  onCancel,
}: {
  id: string;
  /** What the price field starts with (a price typed before F2). */
  initialPrice?: string;
  /** What the description field starts with. */
  defaultName: string;
  withIvaRate: boolean;
  onAdd: (item: CustomItem) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(defaultName);
  const [price, setPrice] = useState(initialPrice);
  const [quantity, setQuantity] = useState("1");
  const [ivaRateId, setIvaRateId] = useState(String(DEFAULT_IVA_RATE_ID));

  const priceCents = parsePriceToCents(price);
  const priceInvalid = price.trim() !== "" && priceCents === undefined;
  const quantityValue = Number(quantity.trim());
  const quantityValid =
    quantity.trim() !== "" &&
    Number.isInteger(quantityValue) &&
    quantityValue >= 1 &&
    quantityValue <= 9_999;
  const canAdd = name.trim() !== "" && priceCents !== undefined && quantityValid;

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canAdd) return;
    onAdd({
      name: name.trim(),
      unitPriceCents: priceCents!,
      quantity: quantityValue,
      ivaRateId: withIvaRate ? Number(ivaRateId) : undefined,
    });
  }

  return (
    <form
      id={id}
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        // An Escape the IVA select already used to close itself stays there.
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onCancel();
        }
      }}
      className="flex flex-col gap-3 rounded-lg border p-3"
      aria-label="Ítem manual"
    >
      <p className="text-sm font-medium">Ítem manual (no se guarda en el catálogo)</p>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
        <Field>
          <FieldLabel htmlFor="custom-name">Descripción</FieldLabel>
          <Input
            id="custom-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ej. Bolsa reutilizable"
            autoComplete="off"
            maxLength={80}
          />
        </Field>
        <Field data-invalid={priceInvalid}>
          <FieldLabel htmlFor="custom-price">Precio unit. (ARS)</FieldLabel>
          <Input
            id="custom-price"
            autoFocus
            inputMode="decimal"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            placeholder="1500,00"
            autoComplete="off"
            aria-invalid={priceInvalid}
          />
        </Field>
        <Field data-invalid={quantity.trim() !== "" && !quantityValid}>
          <FieldLabel htmlFor="custom-quantity">Cantidad</FieldLabel>
          <Input
            id="custom-quantity"
            inputMode="numeric"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            autoComplete="off"
            aria-invalid={quantity.trim() !== "" && !quantityValid}
          />
        </Field>
        {withIvaRate && (
          <Field>
            <FieldLabel htmlFor="custom-iva">IVA</FieldLabel>
            <Select
              items={ivaItems}
              value={ivaRateId}
              onValueChange={(next) => setIvaRateId(next as string)}
            >
              <SelectTrigger id="custom-iva" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ivaItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      </div>
      {priceInvalid && (
        <p className="text-sm text-destructive">
          El precio debe ser un importe positivo con hasta dos decimales (ej.
          1500,00).
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancelar
          <Kbd>Esc</Kbd>
        </Button>
        <Button type="submit" disabled={!canAdd}>
          Agregar al ticket
          <Kbd>Enter</Kbd>
        </Button>
      </div>
    </form>
  );
}

/**
 * Assembles the thermal-ticket payload from the invoice result plus the ARCA
 * config. Server amounts are cents; the ticket (and the ARCA QR) use pesos.
 */
function toPrintable(
  result: CreateInvoiceResult,
  settings: ConfiguredSettings,
): PrintableInvoice | undefined {
  if (result.status !== "approved" || !result.cae) return undefined;
  return {
    createdAt: result.createdAt,
    environment: settings.environment,
    cuit: settings.cuit,
    pointOfSale: result.pointOfSale,
    voucherType: VOUCHER_TYPE_BY_CLASS[result.invoiceClass],
    voucherNumber: result.voucherNumber,
    amount: result.totalCents / 100,
    currency: "PES",
    cae: result.cae,
    caeExpiration: result.caeExpiration,
    docTipo: result.receptorDocTipo,
    docNro: result.receptorDocNro,
    receptorCondicionIVAId: result.receptorCondicionIVAId,
    netAmount: result.netCents / 100,
    ivaAmount: result.ivaCents / 100,
    items: result.items.map((item) => ({
      description: item.name,
      quantity: item.quantity,
      totalAmount: item.totalCents / 100,
    })),
  };
}

function businessInfo(settings: ConfiguredSettings): BusinessInfo {
  return {
    name: settings.businessName,
    address: settings.businessAddress,
    grossIncome: settings.grossIncome,
    activityStart: settings.activityStart,
    ivaCondition: settings.issuerIvaCondition,
  };
}

function InvoiceResult({
  result,
  settings,
  printOnMount = false,
}: {
  result: CreateInvoiceResult;
  settings: ConfiguredSettings;
  printOnMount?: boolean;
}) {
  const approved = result.status === "approved";
  const printable = toPrintable(result, settings);
  const authorizationHint = classAAuthorizationHint(
    result.invoiceClass,
    result.errors,
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Resultado
          {approved ? (
            <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
              Aprobada
            </Badge>
          ) : (
            <Badge variant="destructive">Rechazada</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p>
          {invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[result.invoiceClass])}{" "}
          {formatVoucher(result.pointOfSale, result.voucherNumber)} ·{" "}
          {formatCents(result.totalCents)}
        </p>
        {result.discountCents > 0 && (
          <p className="text-muted-foreground">
            Descuento −{formatCents(result.discountCents)}
            {result.globalDiscountPercent !== undefined &&
              ` (incluye ${result.globalDiscountPercent}% global)`}
          </p>
        )}
        <p className="text-muted-foreground">
          Neto {formatCents(result.netCents)} · IVA{" "}
          {formatCents(result.ivaCents)}
        </p>
        {result.cae && (
          <p>
            CAE <span className="font-mono">{result.cae}</span>
            {result.caeExpiration && (
              <span className="text-muted-foreground">
                {" "}
                · vence {formatYyyymmdd(result.caeExpiration)}
              </span>
            )}
          </p>
        )}
        {result.errors.length > 0 && (
          <ul className="list-inside list-disc text-destructive">
            {result.errors.map((error) => (
              <li key={error.code}>
                [{error.code}] {error.msg}
              </li>
            ))}
          </ul>
        )}
        {authorizationHint && (
          <p className="text-muted-foreground">{authorizationHint}</p>
        )}
        {result.observations.length > 0 && (
          <ul className="list-inside list-disc text-muted-foreground">
            {result.observations.map((obs) => (
              <li key={obs.code}>
                [{obs.code}] {obs.msg}
              </li>
            ))}
          </ul>
        )}
        {printable && (
          <div className="pt-2">
            <PrintTicketButton
              buildTicket={(width) =>
                buildFacturaTicket(printable, businessInfo(settings), width)
              }
              showWidthToggle
              printOnMount={printOnMount}
            />
          </div>
        )}
        <HistoryHint reprintable={printable !== undefined} />
      </CardContent>
    </Card>
  );
}
