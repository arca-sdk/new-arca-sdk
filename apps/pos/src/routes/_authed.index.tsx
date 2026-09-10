import { useMemo, useRef, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { Minus, Plus, ScanBarcode, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Input } from "@arca-sdk/ui/components/input";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import { InvoiceClassSelector } from "@arca-sdk/ui/components/invoice-class-selector";
import { ReceptorFields } from "@arca-sdk/ui/components/receptor-fields";
import { Separator } from "@arca-sdk/ui/components/separator";
import {
  INVOICE_HOTKEYS,
  useHotkey,
  useHotkeyLabel,
} from "@arca-sdk/ui/lib/hotkeys";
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
  addScan,
  removeLine,
  setQuantity,
  type CartLine,
  type ScannedProduct,
} from "#/lib/cart.ts";
import {
  availableInvoiceClasses,
  cartTotals,
  classAAuthorizationHint,
  discountedLineTotalCents,
  discountLabel,
  invoiceClassLabel,
  isFacturaAFamily,
  isValidDiscountPercent,
  listLineTotalCents,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
  type IssuerIvaCondition,
} from "@arca-sdk/core/invoice";
import { createSearchIndex } from "@arca-sdk/core/search";
import {
  settingsQueryOptions,
  terminalSettingsQueryOptions,
} from "#/lib/queries";
import {
  formatCents,
  formatVoucher,
  formatYyyymmdd,
} from "@arca-sdk/core/format";
import {
  createInvoice,
  createSale,
  type CreateInvoiceResult,
  type CreateSaleResult,
  type SettingsView,
} from "#/server/functions";
import {
  cancelTerminalPayment,
  dismissTerminalPayment,
  startTerminalPayment,
  syncTerminalPayment,
} from "#/server/mercadopago";
import { TerminalPaymentList } from "@arca-sdk/payments/components/terminal-payment-list";
import { TerminalPaymentPanel } from "@arca-sdk/payments/components/terminal-payment-panel";
import { describePaymentMethod } from "@arca-sdk/payments/lib/terminal-payment";

export const Route = createFileRoute("/_authed/")({ component: Home });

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
  const classes = availableInvoiceClasses(
    issuerCondition,
    settings.facturaALeyenda,
  );
  const { data: products } = useQuery(
    convexQuery(api.products.listProducts, {}),
  );
  const { data: terminal } = useQuery(terminalSettingsQueryOptions);
  /** A Point terminal is linked, so the ticket can be charged on it. */
  const pointReady =
    terminal?.configured === true && terminal.terminalId !== undefined;
  const [lines, setLines] = useState<CartLine[]>([]);
  /** What the scanner or the cashier typed: a barcode or part of a name. */
  const [query, setQuery] = useState("");
  /** Index into `suggestions` of the row Enter would add. */
  const [highlighted, setHighlighted] = useState(0);
  const [scanError, setScanError] = useState<string | undefined>();
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  const [saleResult, setSaleResult] = useState<CreateSaleResult | undefined>();
  /** Whether the approved invoice or recorded sale goes straight to print. */
  const [printRequested, setPrintRequested] = useState(false);
  /**
   * The charge currently on the terminal. `fromList` marks one reopened from
   * the unfinished list, whose factura must not clear the cart on screen.
   */
  const [activePayment, setActivePayment] = useState<
    { reference: string; print: boolean; fromList: boolean } | undefined
  >();
  /* classes[0] is the issuer's default: C for Monotributo, B for RI. */
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass>(classes[0]!);
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  /** Whole-ticket discount (e.g. cash payment) as typed, e.g. "10". */
  const [globalDiscount, setGlobalDiscount] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const createHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.create);
  const printHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.createAndPrint);
  const saleHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.sale);
  const salePrintHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.saleAndPrint);

  const catalog = useMemo(
    () =>
      new Map<string, ScannedProduct>(
        (products ?? []).map((p) => [p.barcode, p]),
      ),
    [products],
  );
  const searchIndex = useMemo(
    () =>
      createSearchIndex(products ?? [], {
        text: (p) => p.name,
        code: (p) => p.barcode,
      }),
    [products],
  );
  // An exact barcode is the scanner's path and never opens the list, so a
  // scan adds the product on Enter no matter what else would match.
  const suggestions = useMemo(() => {
    const text = query.trim();
    if (text === "" || catalog.has(text)) return [];
    return searchIndex.search(text, 8);
  }, [catalog, searchIndex, query]);
  const active = Math.min(highlighted, Math.max(suggestions.length - 1, 0));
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
  // factura recorded for other fiscal data; the sale has none of those.
  const invoiceOperation = useOperationId([
    lines,
    globalDiscountPercent,
    invoiceClass,
    receptorCuit,
    receptorCondicionIVAId,
    receptorDoc,
  ]);
  const saleOperation = useOperationId([lines, globalDiscountPercent]);

  /** Class and receiver exactly as the server functions expect them. */
  const fiscalData = () => ({
    invoiceClass,
    globalDiscountPercent,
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
  });

  const mutation = useMutation({
    mutationFn: ({
      items,
      operationId,
    }: {
      items: { barcode: string; quantity: number }[];
      print: boolean;
      operationId: string;
    }) => createInvoice({ data: { items, operationId, ...fiscalData() } }),
    onSuccess: (invoice, { print }) => {
      setResult(invoice);
      setPrintRequested(print);
      if (invoice.status === "approved") {
        invoiceOperation.clear();
        setLines([]);
        setReceptorCuit("");
        setReceptorDoc("");
        // The global discount is per ticket (it depends on how this customer
        // pays), so it does not carry over to the next one.
        setGlobalDiscount("");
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
      items: { barcode: string; quantity: number }[];
      print: boolean;
      operationId: string;
    }) => createSale({ data: { items, globalDiscountPercent, operationId } }),
    onSuccess: (sale, { print }) => {
      setSaleResult(sale);
      setPrintRequested(print);
      setLines([]);
      setGlobalDiscount("");
      saleOperation.clear();
    },
    onSettled: () => inputRef.current?.focus(),
  });

  // The terminal path: the same cart and fiscal data go to the server, which
  // prices the lines, sends the total to the Point and freezes the request;
  // the factura follows once the charge is approved (ActiveTerminalPayment).
  const pointMutation = useMutation({
    mutationFn: ({
      items,
      operationId,
    }: {
      items: { barcode: string; quantity: number }[];
      print: boolean;
      operationId: string;
    }) => startTerminalPayment({ data: { items, operationId, ...fiscalData() } }),
    onSuccess: (payment, { print }) => {
      setActivePayment({ reference: payment.reference, print, fromList: false });
    },
  });

  /** The A family needs an identified receiver before the button enables. */
  const receptorReady =
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;

  function addProduct(product: ScannedProduct) {
    setLines((current) => addScan(current, product));
    setScanError(undefined);
    // A new scan starts a new ticket view; drop the previous result.
    setResult(undefined);
    setSaleResult(undefined);
    mutation.reset();
    saleMutation.reset();
    setQuery("");
    setHighlighted(0);
    inputRef.current?.focus();
  }

  function handleScan(event: React.FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;

    const product = catalog.get(text) ?? suggestions[active];
    if (product) {
      addProduct(product);
      return;
    }
    setScanError(`Ningún producto coincide con «${text}».`);
    setQuery("");
    setHighlighted(0);
    inputRef.current?.focus();
  }

  function handleQueryKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setQuery("");
      setHighlighted(0);
      return;
    }
    if (suggestions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted(Math.min(active + 1, suggestions.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted(Math.max(active - 1, 0));
    }
  }

  const busy =
    mutation.isPending ||
    saleMutation.isPending ||
    pointMutation.isPending ||
    activePayment !== undefined;
  const canInvoice =
    lines.length > 0 && receptorReady && !globalDiscountInvalid && !busy;
  // A sale without invoice needs no receiver, only a non-empty cart.
  const canSell = lines.length > 0 && !globalDiscountInvalid && !busy;
  const canCharge = canInvoice && pointReady;

  const cartItems = () =>
    lines.map((line) => ({ barcode: line.barcode, quantity: line.quantity }));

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

  function handlePoint(print: boolean) {
    if (!canCharge) return;
    setResult(undefined);
    setSaleResult(undefined);
    mutation.reset();
    saleMutation.reset();
    // The factura keeps the cart's key (so it can never be emitted twice for
    // this ticket); each charge gets its own reference on the server.
    pointMutation.mutate({
      items: cartItems(),
      print,
      operationId: invoiceOperation.acquire(),
    });
  }

  /** The factura the terminal charge turned into (approved or rejected). */
  function handleTerminalInvoice(invoice: CreateInvoiceResult) {
    setResult(invoice);
    setPrintRequested(activePayment?.print ?? false);
    if (invoice.status === "approved") {
      if (!activePayment?.fromList) {
        invoiceOperation.clear();
        setLines([]);
        setReceptorCuit("");
        setReceptorDoc("");
        setGlobalDiscount("");
      }
      setActivePayment(undefined);
      inputRef.current?.focus();
    }
  }

  // Enter belongs to the scanner, so every billing action lives on a chord.
  useHotkey(INVOICE_HOTKEYS.create, () => handleInvoice(false), canInvoice);
  useHotkey(
    INVOICE_HOTKEYS.createAndPrint,
    () => handleInvoice(true),
    canInvoice,
  );
  useHotkey(INVOICE_HOTKEYS.sale, () => handleSale(false), canSell);
  useHotkey(INVOICE_HOTKEYS.saleAndPrint, () => handleSale(true), canSell);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ScanBarcode className="size-4" />
            Escanear o buscar producto
          </CardTitle>
          <CardDescription>
            Escaneá el código o escribí parte del nombre (sirve con errores de
            tipeo). <Kbd>↑</Kbd> <Kbd>↓</Kbd> para elegir, <Kbd>Enter</Kbd>{" "}
            para agregar.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <form onSubmit={handleScan} className="relative flex gap-2">
            <Input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlighted(0);
              }}
              onKeyDown={handleQueryKeyDown}
              placeholder="Código de barras o nombre (Enter para agregar)"
              autoComplete="off"
              aria-label="Código de barras o nombre"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={suggestions.length > 0}
              aria-controls="product-suggestions"
              aria-activedescendant={
                suggestions.length > 0
                  ? `product-suggestion-${active}`
                  : undefined
              }
            />
            <Button type="submit">Agregar</Button>
            {suggestions.length > 0 && (
              <ul
                id="product-suggestions"
                role="listbox"
                aria-label="Productos que coinciden"
                className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-md"
              >
                {suggestions.map((product, index) => (
                  <li
                    key={product._id}
                    id={`product-suggestion-${index}`}
                    role="option"
                    aria-selected={index === active}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm",
                      index === active && "bg-accent text-accent-foreground",
                    )}
                    // Keep the focus (and the list) in the input on click.
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setHighlighted(index)}
                    onClick={() => addProduct(product)}
                  >
                    <span className="truncate font-medium">{product.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {product.barcode} · {formatCents(product.unitPriceCents)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </form>
          {scanError && <p className="text-sm text-destructive">{scanError}</p>}
          {products && products.length === 0 && (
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

      <Card>
        <CardHeader>
          <CardTitle>Ticket</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Todavía no hay productos. Escaneá un código para empezar.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Producto</TableHead>
                  <TableHead>Código</TableHead>
                  <TableHead className="text-right">Precio unit.</TableHead>
                  <TableHead className="text-center">Cantidad</TableHead>
                  <TableHead className="text-right">Subtotal</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((line) => (
                  <TableRow key={line.barcode}>
                    <TableCell className="font-medium">
                      {line.name}
                      {line.discount && (
                        <Badge variant="secondary" className="ml-2">
                          {discountLabel(line.discount)}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {line.barcode}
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
                            setLines((current) =>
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
                        <span className="w-8 text-center tabular-nums">
                          {line.quantity}
                        </span>
                        <Button
                          variant="outline"
                          size="icon-xs"
                          aria-label={`Sumar uno de ${line.name}`}
                          onClick={() =>
                            setLines((current) =>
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
                          setLines((current) =>
                            removeLine(current, line.barcode),
                          )
                        }
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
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

          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">Total</span>
            <span className="text-2xl font-semibold tabular-nums">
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

          {pointReady && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="mr-auto text-sm text-muted-foreground">
                Mercado Pago Point
              </span>
              <Button
                size="lg"
                disabled={!canCharge}
                onClick={() => handlePoint(false)}
              >
                {pointMutation.isPending
                  ? "Enviando a la terminal…"
                  : "Cobrar con Point"}
              </Button>
              <Button
                size="lg"
                variant="outline"
                disabled={!canCharge}
                onClick={() => handlePoint(true)}
              >
                Cobrar con Point e imprimir
              </Button>
            </div>
          )}
          {pointMutation.isError && (
            <p className="text-sm break-words text-destructive">
              {(pointMutation.error as Error).message}
            </p>
          )}

          {mutation.isError && (
            <p className="text-sm break-words text-destructive">
              {(mutation.error as Error).message}
            </p>
          )}
          {saleMutation.isError && (
            <p className="text-sm break-words text-destructive">
              {(saleMutation.error as Error).message}
            </p>
          )}
        </CardContent>
      </Card>

      {activePayment && (
        <ActiveTerminalPayment
          key={activePayment.reference}
          reference={activePayment.reference}
          onInvoice={handleTerminalInvoice}
          onClose={() => setActivePayment(undefined)}
        />
      )}

      {pointReady && (
        <UnfinishedTerminalPayments
          exclude={activePayment?.reference}
          disabled={busy}
          onResume={(reference) => {
            setResult(undefined);
            setSaleResult(undefined);
            setActivePayment({ reference, print: false, fromList: true });
          }}
        />
      )}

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
      </CardContent>
    </Card>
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
    // Factura C authorizes the gross total only; no net/IVA split to print.
    netAmount:
      result.invoiceClass === "C" ? undefined : result.netCents / 100,
    ivaAmount:
      result.invoiceClass === "C" ? undefined : result.ivaCents / 100,
    items: result.items.map((item) => ({
      description: item.name,
      quantity: item.quantity,
      totalAmount: item.totalCents / 100,
    })),
    payment: result.payment
      ? {
          description: describePaymentMethod(result.payment),
          lastFourDigits: result.payment.lastFourDigits,
          installments: result.payment.installments,
          authorizationCode: result.payment.authorizationCode,
        }
      : undefined,
  };
}

/**
 * Follows the charge on the terminal through its live Convex row and hands
 * the shared panel the server functions that poll, emit and cancel.
 */
function ActiveTerminalPayment({
  reference,
  onInvoice,
  onClose,
}: {
  reference: string;
  onInvoice: (invoice: CreateInvoiceResult) => void;
  onClose: () => void;
}) {
  const { data: payment } = useQuery(
    convexQuery(api.terminalPayments.getByReference, { reference }),
  );
  return (
    <TerminalPaymentPanel
      payment={payment}
      sync={() => syncTerminalPayment({ data: { reference } })}
      cancel={() => cancelTerminalPayment({ data: { reference } })}
      onInvoice={onInvoice}
      onClose={onClose}
    />
  );
}

/** Charges sent to the terminal that still lack their factura. */
function UnfinishedTerminalPayments({
  exclude,
  disabled,
  onResume,
}: {
  exclude?: string;
  disabled: boolean;
  onResume: (reference: string) => void;
}) {
  const { data } = useQuery(
    convexQuery(api.terminalPayments.listUnfinished, {}),
  );
  const payments = (data ?? []).filter(
    (payment) => payment.reference !== exclude,
  );
  return (
    <TerminalPaymentList
      payments={payments}
      disabled={disabled}
      onResume={onResume}
      onDismiss={(reference) => dismissTerminalPayment({ data: { reference } })}
    />
  );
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
        {result.payment && (
          <p className="text-muted-foreground">
            Pago: {describePaymentMethod(result.payment)}
            {result.payment.lastFourDigits &&
              ` •••• ${result.payment.lastFourDigits}`}
            {result.payment.installments !== undefined &&
              result.payment.installments > 1 &&
              ` · ${result.payment.installments} cuotas`}
          </p>
        )}
        {result.invoiceClass !== "C" && (
          <p className="text-muted-foreground">
            Neto {formatCents(result.netCents)} · IVA{" "}
            {formatCents(result.ivaCents)}
          </p>
        )}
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
      </CardContent>
    </Card>
  );
}
