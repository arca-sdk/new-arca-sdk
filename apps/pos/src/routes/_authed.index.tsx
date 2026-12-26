import { track } from "@arca-sdk/telemetry/posthog";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex, useConvexAuth } from "convex/react";
import {
  ArrowLeftRight,
  History,
  PencilLine,
  Redo2,
  RotateCcw,
  Search,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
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
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildFacturaTicket,
  buildSaleTicket,
  businessInfo,
  type BusinessInfo,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  addCustomLine,
  addScan,
  repriceLines,
  removeCustomLine,
  removeScan,
  setQuantity,
  type CartLine,
  type CustomItem,
  type Removal,
  type ScannedProduct,
} from "#/lib/cart.ts";
import {
  applyPromotions,
  cartTotals,
  classAAuthorizationHint,
  DEFAULT_IVA_RATE_ID,
  invoiceClassLabel,
  isFacturaAFamily,
  isValidDiscountPercent,
  IVA_RATES,
  PAYMENT_METHODS,
  paymentMethodLabel,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
  type Promotion,
  type PaymentMethod,
} from "@arca-sdk/core/invoice";
import { settingsQueryOptions } from "#/lib/queries";
import { useSubscription } from "#/lib/use-subscription.ts";
import {
  lookupCandidates,
  resolveScan,
  scanLookup,
  scannedLine,
} from "#/lib/barcodes";
import {
  useCatalogIndex,
  type CatalogEntry,
  type CatalogIndexState,
} from "#/lib/catalog-index.ts";
import { withPromotion } from "#/lib/promotions.ts";
import {
  FISCAL_DEADLINE_MS,
  SALE_DEADLINE_MS,
  UNCONFIRMED_SALE_ADVICE,
  isConnectionError,
  requestErrorMessage,
  useServerRequest,
  withTimeout,
} from "#/lib/connection.ts";
import { ProductSearchPalette } from "#/components/product-search-palette.tsx";
import { CartTable } from "#/components/cart-table.tsx";
import { UpdateBanner } from "@arca-sdk/ui/components/update-banner";
import { ConnectionBanner } from "#/components/connection-banner.tsx";
import { RegisterHeader } from "#/components/register-header.tsx";
import { RegisterHelpDialog } from "#/components/register-help.tsx";
import { RecentReceiptsDialog } from "#/components/recent-receipts.tsx";
import { FindSaleDialog } from "#/components/find-sale-dialog.tsx";
import { ReturnResult } from "#/components/return-dialog.tsx";
import { ScanErrorDialog } from "#/components/scan-error-dialog.tsx";
import { isTextTarget, useScanner } from "#/lib/use-scanner.ts";
import {
  routeScan,
  type RegisterDialog,
  type ScanRefusalCause,
} from "#/lib/scan-route.ts";
import type { Department } from "#/lib/departments.ts";
import { parseScanEntry } from "#/lib/entry.ts";
import { issuerFromSettings, printableLines } from "#/lib/receipts.ts";
import { ticketLookupCode } from "#/lib/ticket-code.ts";
import { UNLINKED_CREDIT_NOTE_ENABLED } from "#/lib/unlinked-return.ts";
import {
  CHARGE_SETTLE_MS,
  earlierCharge,
  exchangeCredit,
  exchangeOriginal,
  returnableArgs,
  saveExchange,
  updateExchange,
  useExchange,
  type EarlierCharge,
  type Exchange,
  type ExchangeCharge,
  type ExchangeCredit,
  type ExchangeOriginal,
} from "#/lib/returns.ts";
import {
  formatCents,
  formatTimestamp,
  formatVoucher,
  formatYyyymmdd,
  localUtcOffsetMinutes,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import {
  createInvoice,
  createReturn,
  createSale,
  createUnlinkedReturn,
  type CartRequestItem,
  type CreateInvoiceResult,
  type CreateReturnResult,
  type CreateSaleResult,
  type SettingsView,
  type UnlinkedReturnRequest,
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

/** What the scan field holds. */
interface ScanText {
  value: string;
  /**
   * Set when `value` is the entry the last add left there, selected, for
   * Enter to add one more; anything the cashier types clears it.
   */
  left?: true;
}

/** The last `-` entry, for the status line under the scan field. */
interface LastRemoved {
  name: string;
  removed: number;
  /** Units the line still has; 0 when it left the ticket. */
  remaining: number;
}

type ConfiguredSettings = Extract<SettingsView, { configured: true }>;

/** The return of the exchange just charged (or ended without a sale), shown with the sale. */
interface ExchangeOutcome {
  /** The ticket given back; undefined for goods returned without their sale. */
  original?: ExchangeOriginal;
  returned: CreateReturnResult;
  /** Whether the refund went toward the new sale rather than back to the customer. */
  appliedToSale: boolean;
}

/**
 * The register fills the viewport and faces the customer as much as the
 * cashier, so it draws its own thin title bar (see RegisterHeader) instead
 * of the back-office navigation. On wide screens the ticket and the total
 * sit side by side and each scrolls on its own; on narrow ones they stack
 * and the page scrolls.
 */
function Home() {
  const { data: settings } = useQuery(settingsQueryOptions);
  const { access, data } = useSubscription();
  const { isAuthenticated } = useConvexAuth();
  const [helpOpen, setHelpOpen] = useState(false);
  const helpHotkeyLabel = useHotkeyLabel(CART_HOTKEYS.help);

  // Only the register closes. Keep its navigation and the back office
  // available for receipts and returns, even when the trial has ended.
  if (access && !access.allowed) {
    return (
      <RegisterScreen>
        <div className="m-auto flex max-w-md flex-col gap-4 p-4 text-center">
          <h1 className="text-xl font-semibold tracking-tight">
            La suscripción del negocio está vencida
          </h1>
          <p className="text-sm text-muted-foreground">
            {data?.isAdmin
              ? "Renovala para volver a vender."
              : "Avisale a un administrador del negocio para que la renueve."}
          </p>
          <Button render={<Link to="/billing" />}>Ver suscripción</Button>
          <Button variant="outline" render={<Link to="/history" />}>
            Comprobantes y devoluciones
          </Button>
        </div>
      </RegisterScreen>
    );
  }

  return (
    <RegisterScreen
      onHelp={isAuthenticated && settings ? () => setHelpOpen(true) : undefined}
      helpLabel={helpHotkeyLabel}
    >
      {isAuthenticated && (
        <RegisterCatalog
          settings={settings}
          helpOpen={helpOpen}
          setHelpOpen={setHelpOpen}
        />
      )}
      {(!settings || !isAuthenticated) && (
        <p className="p-4 text-sm text-muted-foreground">Cargando…</p>
      )}
    </RegisterScreen>
  );
}

interface RegisterHelp {
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
}

/** Restore the catalog as soon as Convex has an identity, alongside settings. */
function RegisterCatalog({
  settings,
  ...help
}: RegisterHelp & { settings: SettingsView | undefined }) {
  const { orgId } = Route.useRouteContext();
  const catalog = useCatalogIndex(orgId);
  if (!settings) return null;
  return <PosTicket settings={settings} catalog={catalog} {...help} />;
}

/** The viewport-high frame: title bar on top, the rest given to `children`. */
function RegisterScreen({
  children,
  onHelp,
  helpLabel,
}: {
  children: React.ReactNode;
  onHelp?: () => void;
  helpLabel?: string;
}) {
  return (
    <div className="flex h-dvh flex-col">
      <RegisterHeader onHelp={onHelp} helpLabel={helpLabel} />
      <UpdateBanner className="m-4 mb-0 shrink-0" />
      <ConnectionBanner className="m-4 mb-0 shrink-0" />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
        {children}
      </div>
    </div>
  );
}

function PosTicket({
  settings,
  catalog,
  helpOpen,
  setHelpOpen,
}: RegisterHelp & { settings: SettingsView; catalog: CatalogIndexState }) {
  const issuer = issuerFromSettings(settings);
  const classes = issuer?.invoiceClasses ?? [];
  // Only A/B invoices send the manual line's IVA rate to ARCA.
  const withIvaRate =
    settings.configured && settings.issuerIvaCondition === "responsable_inscripto";
  const convex = useConvex();
  const { data: hasProducts } = useQuery(
    convexQuery(api.products.hasProducts, {}),
  );
  const { data: scaleTemplates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  // Promotions (the Promociones page): a handful of rows, so a live
  // subscription. None while loading — the server prices the ticket again
  // from the live list anyway.
  const { data: promotions = EMPTY_PROMOTIONS } = useQuery(
    convexQuery(api.promotions.listPromotions, {}),
  );
  const promotionNames = useMemo(
    () => new Map(promotions.map((promotion) => [promotion.id, promotion.name])),
    [promotions],
  );
  // Department keys (Configuración → Teclas de departamento); none while
  // loading, so a key typed before they arrive goes to the lookup and says
  // "not found" instead of adding a line with the wrong description.
  const { data: departments = EMPTY_DEPARTMENTS } = useQuery(
    convexQuery(api.settings.getDepartments, {}),
  );
  // Whether a scan that did not go in holds the register (Configuración →
  // Productos que no se agregan); on while it loads, as it is by default.
  const { data: scanErrorDialog = true } = useQuery(
    convexQuery(api.settings.getScanErrorDialog, {}),
  );
  // Every cart edit (scan, ±1, remove) is one undo step; billing the cart
  // resets the history so nothing can be walked back past a recorded sale.
  const cart = useHistoryState<CartLine[]>([]);
  const lines = cart.value;
  /**
   * What the scan field holds: what the scanner or the cashier typed (a
   * barcode, a PLU), or the entry the last add left there (see
   * leaveInField).
   */
  const [scanText, setScanText] = useState<ScanText>({ value: "" });
  const query = scanText.value;
  /** Text typed or cleared by the cashier is no longer the entry left there. */
  function setQuery(value: string) {
    setScanText({ value });
  }
  /** Whether the product search (F3) is open. */
  const [searchOpen, setSearchOpen] = useState(false);
  /** Whether the list of the latest tickets (F4) is open. */
  const [recentOpen, setRecentOpen] = useState(false);
  /** Whether the search for the sale a customer returns something from (F8) is open. */
  const [findOpen, setFindOpen] = useState(false);
  const { orgId, isAdmin } = Route.useRouteContext();
  // A line is scanned with the promotions known at that moment. When the
  // list arrives later (a scan before it loaded) or changes while the ticket
  // is open, the lines are priced again from the catalog copy so the screen
  // matches what the server will charge. A correction, not an edit: it does
  // not add an undo step and reaches the undo/redo states too.
  const catalogProducts = catalog.products;
  const amendCart = cart.amend;
  useEffect(() => {
    if (!catalogProducts) return;
    amendCart((current) =>
      repriceLines(current, (barcode) => {
        const entry = catalogProducts.get(barcode);
        return entry ? applyPromotions(entry, promotions) : undefined;
      }),
    );
  }, [amendCart, catalogProducts, promotions]);
  /** Barcode lookups in flight; scans may overlap, so a count, not a flag. */
  const [pendingScans, setPendingScans] = useState(0);
  /** The lookup chain: each scan waits for the previous one (see addByCode). */
  const scanQueue = useRef<Promise<void>>(Promise.resolve());
  const [scanError, setScanError] = useState<string | undefined>();
  /**
   * The scans that did not reach the ticket, held on screen until the
   * cashier closes them (see ScanErrorDialog). Kept after closing so the
   * dialog does not go blank while it fades out.
   */
  const [scanFailures, setScanFailures] = useState<ScanFailures>(
    NO_SCAN_FAILURES,
  );
  /**
   * Mirrors `scanFailures.open` without waiting for a render, so a scan read
   * right after one failed is already held back.
   */
  const scanFailuresOpen = useRef(false);
  /** Drives the row flash and the status line under the scan field. */
  const [lastAdded, setLastAdded] = useState<LastAdded | undefined>();
  const addSeq = useRef(0);
  const [lastRemoved, setLastRemoved] = useState<LastRemoved | undefined>();
  /**
   * The ticket with every edit made so far, for a `-` entry: it has to say
   * whether the line was there, which a `cart.set` updater cannot report
   * back, and the rendered `lines` lag behind an add that was queued just
   * before it. Each render brings it back in step with the history (an
   * undo, a redo, a reprice).
   */
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const setCart = cart.set;
  /** One undo step, mirrored at once in {@link linesRef}. */
  const setLines = useCallback(
    (update: (current: CartLine[]) => CartLine[]) => {
      linesRef.current = update(linesRef.current);
      setCart(update);
    },
    [setCart],
  );
  /** Whether the form for an item outside the catalog is open. */
  const [customOpen, setCustomOpen] = useState(false);
  /** A price typed in the scan field when F2 was pressed; the form starts with it. */
  const [customInitialPrice, setCustomInitialPrice] = useState("");
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  const [saleResult, setSaleResult] = useState<CreateSaleResult | undefined>();
  /** Whether `saleResult` is a cart saved because its factura was left pending. */
  const [invoicePending, setInvoicePending] = useState(false);
  /** Whether the approved invoice or recorded sale goes straight to print. */
  const [printRequested, setPrintRequested] = useState(false);
  /* classes[0] is the issuer's default: C for Monotributo, B for RI. */
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass | undefined>(
    classes[0],
  );
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  /**
   * Once a ticket is charged, back to the default class with no receiver:
   * the receiver was that customer's, and Factura A is the exception, so a
   * cashier who forgets to switch back would issue every following ticket
   * as an A for the same CUIT.
   */
  function resetReceiver() {
    setInvoiceClass(classes[0]);
    setReceptorCuit("");
    setReceptorCondicionIVAId(String(RECEPTOR_CONDITIONS_A[0].id));
    setReceptorDoc("");
  }
  // Setup can finish on another device. Reset just the fiscal fields so an
  // open cart and its sale operation ID survive a settings refresh.
  const classKey = classes.join(",");
  const [previousClassKey, setPreviousClassKey] = useState(classKey);
  if (classKey !== previousClassKey) {
    setPreviousClassKey(classKey);
    resetReceiver();
  }

  /** Whole-ticket discount (e.g. cash payment) as typed, e.g. "10". */
  const [globalDiscount, setGlobalDiscount] = useState("");
  /**
   * How this ticket is paid. Only the reports use it (ARCA never sees it);
   * cash is the default because it is what most tickets are, so the cashier
   * only touches it for a card or a transfer.
   */
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  /**
   * The exchange this ticket pays for, if any (see Exchange): units of an
   * earlier ticket the customer gives back toward what they take now. They
   * are credited against this ticket, and the charge records their return
   * first, then this sale.
   */
  const exchange = useExchange(orgId);
  const { data: exchangeTicket, isError: exchangeTicketError } = useQuery(
    convexQuery(
      api.returns.getReturnable,
      exchange && "ref" in exchange && !exchange.returned && !exchange.attempt
        ? returnableArgs(exchange.ref)
        : "skip",
    ),
  );
  const credit: ExchangeCredit | undefined =
    exchange && exchangeCredit(exchange, exchangeTicket, exchangeTicketError);
  // A return sent whose answer never came back: whether the server has it.
  const { data: exchangeReturnState } = useQuery(
    convexQuery(
      api.returns.returnStateByOperation,
      exchange?.attempt && !exchange.returned
        ? { operationId: exchange.returnOperationId }
        : "skip",
    ),
  );
  // Once the return is sent its refund goes out in one payment method, and
  // the new sale is charged in the same one: then the method's total moves
  // by the difference, which is what the customer actually paid or got
  // back.
  const lockedPaymentMethod =
    exchange?.returned?.paymentMethod ?? exchange?.attempt?.paymentMethod;
  const [exchangeOutcome, setExchangeOutcome] = useState<
    ExchangeOutcome | undefined
  >();
  const inputRef = useRef<HTMLInputElement>(null);
  // The entry left in the scan field is selected, so the next keystroke or
  // scan replaces it instead of landing after it. With the focus elsewhere
  // (the search, a dialog), handleQueryFocus selects it when focus returns.
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (scanText.left && field !== null && field === document.activeElement) {
      field.select();
    }
  }, [scanText]);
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
  const recentHotkeyLabel = useHotkeyLabel(CART_HOTKEYS.recentReceipts);
  const returnsHotkeyLabel = useHotkeyLabel(CART_HOTKEYS.returns);

  const globalDiscountPercent = (() => {
    if (globalDiscount.trim() === "") return undefined;
    const percent = Number(globalDiscount.trim());
    return isValidDiscountPercent(percent) ? percent : undefined;
  })();
  const globalDiscountInvalid =
    globalDiscount.trim() !== "" && globalDiscountPercent === undefined;
  const totals = cartTotals(lines, globalDiscountPercent);
  /** What the customer pays (positive) or gets back (negative) in an exchange. */
  const balanceCents =
    credit?.status === "ready" ? totals.totalCents - credit.totalCents : undefined;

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

  // Billing locks the cart while its request is in flight, so that wait is
  // bounded: the request fails once the link is known to be down instead of
  // hanging, and the cashier gets the cart back to keep scanning.
  const { offline, send } = useServerRequest();

  /**
   * Records the return of the exchange a cart pays for, before its sale:
   * only once (a recorded return is not asked for again), under the key
   * stored with the exchange, so a retry replays it, and in the payment
   * method the difference moves in. A rejected nota de crédito recorded
   * nothing, so the charge stops there and the next one asks ARCA again,
   * under a new key.
   */
  async function recordExchangeReturn(
    pending: Exchange,
  ): Promise<CreateReturnResult> {
    if (pending.returned) return pending.returned;
    const method = pending.attempt?.paymentMethod ?? paymentMethod;
    const asCreditNote = pending.attempt?.creditNote ?? undefined;
    const returned = await send(
      () =>
        "ref" in pending
          ? createReturn({
              data: {
                ref: pending.ref,
                lines: pending.lines,
                restock: pending.restock,
                paymentMethod: method,
                operationId: pending.returnOperationId,
                utcOffsetMinutes: localUtcOffsetMinutes(),
              },
            })
          : createUnlinkedReturn({
              data: {
                items: pending.unlinked.map((line) => ({
                  barcode: line.barcode,
                  quantity: line.quantity,
                  unitPriceCents: line.unitPriceCents,
                })),
                restock: pending.restock,
                paymentMethod: method,
                creditNote: asCreditNote,
                operationId: pending.returnOperationId,
                utcOffsetMinutes: localUtcOffsetMinutes(),
              },
            }),
      // Only a nota de crédito goes through ARCA.
      ("ref" in pending ? pending.ref.kind === "invoice" : asCreditNote)
        ? FISCAL_DEADLINE_MS
        : SALE_DEADLINE_MS,
    );
    const creditNote = returned.creditNote;
    if (creditNote?.status === "rejected") {
      saveExchange(orgId, {
        ...pending,
        returnOperationId: crypto.randomUUID(),
        attempt: undefined,
      });
      const reasons = creditNote.errors
        .map((error) => `[${error.code}] ${error.msg}`)
        .join(" · ");
      throw new Error(
        `ARCA rechazó la nota de crédito del cambio${reasons ? `: ${reasons}` : ""}. ` +
          "No se registró nada: corregí la causa y volvé a cobrar.",
      );
    }
    saveExchange(orgId, { ...pending, returned });
    return returned;
  }

  /**
   * Notes on the exchange the request about to charge its new sale (see
   * Exchange.charge), so the server can be asked about it if its answer
   * never comes. `returned` is the return as just recorded.
   */
  function noteExchangeCharge(
    pending: Exchange,
    returned: CreateReturnResult,
    kind: ExchangeCharge["kind"],
    operationId: string,
  ) {
    saveExchange(orgId, {
      ...pending,
      returned,
      charge: { kind, operationId, at: Date.now() },
    });
  }

  /**
   * The server answered the charge without recording a sale (a rejected
   * factura, a ticket it refused, a receiver it could not validate, or
   * "another request of this charge is still running"); what that means
   * depends on what it holds under the key (see ExchangeCharge.answered).
   */
  function noteChargeAnswered(operationId: string) {
    updateExchange(orgId, (current) =>
      current.charge?.operationId === operationId
        ? { ...current, charge: { ...current.charge, answered: true } }
        : current,
    );
  }

  /** The exchange is over: its return leaves the ticket for the result cards. */
  function finishExchange(
    original: ExchangeOriginal | undefined,
    returned: CreateReturnResult,
    appliedToSale: boolean,
  ) {
    setExchangeOutcome({ original, returned, appliedToSale });
    saveExchange(orgId, undefined);
  }

  const mutation = useMutation({
    mutationFn: async ({
      invoiceClass,
      items,
      operationId,
      exchange: pending,
    }: {
      invoiceClass: InvoiceClass;
      items: CartRequestItem[];
      print: boolean;
      operationId: string;
      /** The exchange the cart pays for: its return is recorded first. */
      exchange?: Exchange;
    }) => {
      const returned = pending && (await recordExchangeReturn(pending));
      if (pending && returned) {
        noteExchangeCharge(pending, returned, "invoice", operationId);
      }
      const invoice = await send(
        () =>
          createInvoice({
            data: {
              items,
              invoiceClass,
              environmentHint: issuer?.environment,
              globalDiscountPercent,
              paymentMethod: returned?.paymentMethod ?? paymentMethod,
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
        FISCAL_DEADLINE_MS,
      );
      return { invoice, returned };
    },
    onSuccess: (
      { invoice, returned },
      { print, operationId, exchange: pending },
    ) => {
      track(`invoice_${invoice.status}`);
      setPrintRequested(print);
      if (invoice.status === "rejected") noteChargeAnswered(operationId);
      if (invoice.status === "pending") {
        // ARCA's answer never came (or ARCA could not be reached): the
        // cart was saved as a ticket waiting on its factura, so it leaves
        // the register like any recorded sale, the next customer is not
        // held up, and the retry happens from the latest tickets (F4).
        setSaleResult(invoice.sale);
        setInvoicePending(true);
      } else {
        setResult(invoice);
      }
      if (invoice.status !== "rejected") {
        invoiceOperation.clear();
        cart.reset([]);
        setLastRemoved(undefined);
        resetReceiver();
        // The global discount and the payment method are per ticket (they
        // depend on how this customer pays), so neither carries over.
        setGlobalDiscount("");
        setPaymentMethod("cash");
        // Nor does the last item: Enter must not add it to the next ticket.
        leaveInField();
        if (pending && returned) {
          finishExchange(exchangeOriginal(pending), returned, true);
        }
      }
    },
    // An error the server answered with, unlike one of the link (see
    // ExchangeCharge.answered).
    onError: (error, { operationId }) => {
      if (!isConnectionError(error)) noteChargeAnswered(operationId);
    },
    onSettled: () => inputRef.current?.focus(),
  });

  // The non-fiscal path: same cart, no ARCA, optionally straight to the
  // printer.
  const saleMutation = useMutation({
    mutationFn: async ({
      items,
      operationId,
      exchange: pending,
    }: {
      items: CartRequestItem[];
      print: boolean;
      operationId: string;
      /** The exchange the cart pays for: its return is recorded first. */
      exchange?: Exchange;
    }) => {
      const returned = pending && (await recordExchangeReturn(pending));
      if (pending && returned) {
        noteExchangeCharge(pending, returned, "sale", operationId);
      }
      const sale = await send(
        () =>
          createSale({
            data: {
              items,
              globalDiscountPercent,
              paymentMethod: returned?.paymentMethod ?? paymentMethod,
              operationId,
              utcOffsetMinutes: localUtcOffsetMinutes(),
            },
          }),
        SALE_DEADLINE_MS,
      );
      return { sale, returned };
    },
    onSuccess: ({ sale, returned }, { print, exchange: pending }) => {
      track("ticket_created");
      setSaleResult(sale);
      setInvoicePending(false);
      setPrintRequested(print);
      cart.reset([]);
      setLastRemoved(undefined);
      setGlobalDiscount("");
      setPaymentMethod("cash");
      leaveInField();
      saleOperation.clear();
      if (pending && returned) {
        finishExchange(exchangeOriginal(pending), returned, true);
      }
    },
    onError: (error, { operationId }) => {
      if (!isConnectionError(error)) noteChargeAnswered(operationId);
    },
    onSettled: () => inputRef.current?.focus(),
  });

  // The exchange's sale was sent and no answer said it failed (see
  // Exchange.charge): the server says whether it was recorded. Not while a
  // charge is in flight, whose own answer is on its way. Nothing of an
  // earlier answer is kept (`gcTime`): after each attempt it is asked anew.
  const sentCharge =
    exchange?.charge && !mutation.isPending && !saleMutation.isPending
      ? exchange.charge
      : undefined;
  const { data: sentChargeState } = useQuery({
    ...convexQuery(
      api.returns.returnStateByOperation,
      sentCharge ? { operationId: sentCharge.operationId } : "skip",
    ),
    gcTime: 0,
  });
  const sentChargeSettled = useElapsed(
    sentCharge?.at,
    sentCharge ? CHARGE_SETTLE_MS[sentCharge.kind] : 0,
  );
  const chargedBefore: EarlierCharge | undefined =
    sentCharge &&
    earlierCharge(
      sentChargeState,
      sentChargeSettled,
      sentCharge.answered === true,
    );
  /** The sale is recorded, or may still be: its credit is not to refund, nor to pay another sale. */
  const saleMayBeRecorded =
    chargedBefore === "recorded" || chargedBefore === "unsettled";

  /**
   * Whether a charge under `operationId` has to wait for the one sent
   * before it. The same request again (the ticket as it was, under its
   * key) never does: the server replays it. Any other would be a second
   * sale paid with the same return.
   */
  function heldByEarlierCharge(operationId: string): boolean {
    if (!saleMayBeRecorded || exchange?.charge?.operationId === operationId) {
      return false;
    }
    setScanError(
      chargedBefore === "recorded"
        ? "Este cambio ya se cobró. Cerralo antes de cobrar otra venta."
        : "Todavía no se sabe si el cobro de este cambio quedó registrado. Volvé a cobrar el ticket como estaba, o esperá un momento.",
    );
    return true;
  }

  /** The A family needs an identified receiver before the button enables. */
  const receptorReady =
    !invoiceClass ||
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;

  function clearQuery() {
    setQuery("");
    inputRef.current?.focus();
  }

  /**
   * Leaves `entry` in the scan field, selected, the way the catalog's
   * barcode field keeps the code just scanned: Enter adds one more of it
   * (the item there were two of and was scanned once), and whatever is
   * typed or scanned next replaces it. Without an entry, the one left
   * before goes away, so Enter never adds an item that is no longer the
   * last one added. Either way only over an empty field or the entry left
   * before: what the cashier started typing for the next entry stays.
   */
  function leaveInField(entry?: string) {
    setScanText((current) =>
      current.value !== "" && !current.left
        ? current
        : entry === undefined
          ? { value: "" }
          : { value: entry, left: true },
    );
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

  /**
   * One scan's turn in the queue: prices the code and adds `quantity` of it,
   * or says why it did not go in. On an add the code stays in the scan
   * field, selected, for Enter to add another (see leaveInField).
   */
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
        failScan(`Código no encontrado en el catálogo: ${code}`);
        return;
      }
      line = scannedLine(
        code,
        withPromotion(resolved.product, promotions),
        resolved.scale,
      );
    } catch (error) {
      failScan(`No se pudo agregar ${code}: ${(error as Error).message}`);
      return;
    }
    setLines((current) => addScan(current, line, quantity));
    noteAdded(quantity);
    startNewTicketView();
    // Only the code: after `3*1234`, Enter adds one more, not three.
    leaveInField(code);
  }

  /**
   * A scan that did not reach the ticket. Said under the scan field and,
   * unless the business turned it off, in a dialog that holds the register
   * until the cashier closes it (see ScanErrorDialog). `cause` is the
   * lookup (a code not found, no connection), or where the scan was read
   * (see routeScan). One refused under a `dialog` opens it even with the
   * setting off: that dialog covers the line under the scan field, and the
   * cashier would keep scanning without learning that nothing went in.
   */
  function failScan(
    message: string,
    cause: ScanRefusalCause | "lookup" = "lookup",
  ) {
    setScanError(message);
    if (!scanErrorDialog && cause !== "dialog") return;
    const reopening = !scanFailuresOpen.current;
    scanFailuresOpen.current = true;
    const lookupFailed = cause === "lookup";
    setScanFailures((current) =>
      reopening
        ? { open: true, messages: [message], lookupFailed, ignoredScans: 0 }
        : {
            ...current,
            messages: [...current.messages, message],
            lookupFailed: current.lookupFailed || lookupFailed,
          },
    );
  }

  function closeScanFailures() {
    scanFailuresOpen.current = false;
    setScanFailures((current) => ({ ...current, open: false }));
  }

  /** Points the feedback (row flash, status line) at the last row. */
  function noteAdded(added: number) {
    setScanError(undefined);
    setLastRemoved(undefined);
    setLastAdded({ added, seq: (addSeq.current += 1) });
  }

  /**
   * A correction by hand (±1, remove, undo, redo) is not an add: the row
   * stops flashing and the status line no longer claims units were added.
   */
  const clearFeedback = useCallback(() => {
    setLastAdded(undefined);
    setLastRemoved(undefined);
  }, []);

  // Keep the ticket independent of each keystroke in the scan field.
  const rowControlsDisabled = mutation.isPending || saleMutation.isPending;
  const changeQuantity = useCallback(
    (line: CartLine, quantity: number) => {
      if (rowControlsDisabled) return;
      clearFeedback();
      setLines((current) => setQuantity(current, line.barcode, quantity));
    },
    [rowControlsDisabled, clearFeedback, setLines],
  );

  function undo() {
    clearFeedback();
    cart.undo();
  }

  function redo() {
    clearFeedback();
    cart.redo();
  }

  /**
   * A `-` entry, the register's VOID key: takes units off the line the same
   * entry without the `-` would have added to. It goes through the scan
   * queue, so an add still being looked up lands first, and like an add it
   * leaves a cart being billed alone. One undo step, like any other edit.
   */
  function removeByEntry(
    label: string,
    remove: (current: readonly CartLine[]) => Removal | undefined,
  ): Promise<void> {
    if (mutation.isPending || saleMutation.isPending) return Promise.resolve();
    const next = scanQueue.current.then(() => {
      const removal = remove(linesRef.current);
      if (!removal) {
        setScanError(`No está en el ticket: ${label}`);
        return;
      }
      setLines((current) => remove(current)?.lines ?? current);
      setScanError(undefined);
      setLastAdded(undefined);
      setLastRemoved({
        name: removal.line.name,
        removed: removal.removed,
        remaining: removal.line.quantity - removal.removed,
      });
    });
    scanQueue.current = next;
    return next;
  }

  /**
   * The discount typed in the scan field goes into the discount box as it
   * is, so a percent that is not one (`/1o`, `/150`) shows up there with
   * the box's own error and holds the charge until it is fixed, instead of
   * being dropped without a word. Like a correction by hand it is not an
   * add, so the status line stops describing the last one. A ticket being
   * billed keeps the discount it was sent with, and the field has already
   * taken the entry, so a `/10` typed under the request is answered
   * instead of vanishing.
   */
  function setDiscountByEntry(percent: string) {
    if (mutation.isPending || saleMutation.isPending) {
      setScanError("Esperá a que termine el cobro para cambiar el descuento.");
      return;
    }
    setGlobalDiscount(percent);
    setScanError(undefined);
    clearFeedback();
  }

  /** A new line starts a new ticket view; drop the previous result. */
  function startNewTicketView() {
    setResult(undefined);
    setSaleResult(undefined);
    setInvoicePending(false);
    setExchangeOutcome(undefined);
    mutation.reset();
    saleMutation.reset();
  }

  /**
   * The units a ticket gives back (picked in its return dialog) come to
   * this ticket as an exchange; one already on it that was not recorded
   * yet is replaced.
   */
  function startExchange(next: Exchange) {
    startNewTicketView();
    saveExchange(orgId, next);
    setRecentOpen(false);
    setFindOpen(false);
  }

  /**
   * The exchange as this charge sends it. Its first charge stores the
   * attempt (the credit and the payment method) before anything goes out,
   * so a retry after a lost answer sends the same return (see
   * Exchange.attempt). Goods given back without their sale go out as a
   * nota de crédito of the factura's class and receiver when the charge
   * is a factura and that is allowed (`creditNote`), as a devolución sin
   * factura otherwise (null).
   */
  function exchangeForCharge(
    creditNote: UnlinkedReturnRequest["creditNote"] | null,
  ): Exchange | undefined {
    if (!exchange || exchange.returned || exchange.attempt) return exchange;
    if (credit?.status !== "ready") return exchange;
    const attempted: Exchange = {
      ...exchange,
      attempt: {
        paymentMethod,
        credit,
        at: Date.now(),
        creditNote: "unlinked" in exchange ? creditNote : undefined,
      },
    };
    saveExchange(orgId, attempted);
    return attempted;
  }

  /**
   * Drops an exchange whose return was not recorded: nothing of it
   * happened. Once sent, only when the server says nothing is stored or in
   * flight under its key (see ExchangePanel).
   */
  function cancelExchange() {
    if (busy || exchange?.returned) return;
    saveExchange(orgId, undefined);
    inputRef.current?.focus();
  }

  /**
   * Ends an exchange whose return is recorded without a new sale (the
   * customer took nothing, or gave up): it stays a plain return, and its
   * result says what to refund.
   */
  function endExchangeWithoutSale() {
    if (busy || !exchange?.returned || saleMayBeRecorded) return;
    startNewTicketView();
    setPrintRequested(false);
    finishExchange(exchangeOriginal(exchange), exchange.returned, false);
    inputRef.current?.focus();
  }

  /**
   * Closes an exchange whose sale the server has although its answer never
   * came (see Exchange.charge): nothing is left to charge or refund. The
   * ticket on screen is emptied, since what it holds is that sale (charged
   * again it would be a second one). The return's card comes up for its
   * ticket; the sale's is in the latest tickets (F4).
   */
  function closeChargedExchange() {
    if (busy || !exchange?.returned || chargedBefore !== "recorded") return;
    startNewTicketView();
    cart.reset([]);
    setLastRemoved(undefined);
    invoiceOperation.clear();
    saleOperation.clear();
    // Like a charge that got its answer: the receiver, the discount and
    // the payment method were that ticket's, not the next one's.
    resetReceiver();
    setGlobalDiscount("");
    setPaymentMethod("cash");
    leaveInField();
    setPrintRequested(false);
    finishExchange(exchangeOriginal(exchange), exchange.returned, true);
    inputRef.current?.focus();
  }

  /**
   * An item that is not in the catalog, typed by hand (name + price) or as
   * a department key. Like addByCode, it leaves a cart being billed alone:
   * a line added under the request would be missing from the receipt and
   * wiped with the cart when the request lands. `entry` is the department
   * key and price that added it (`a1500`), left in the scan field to add
   * another; the manual item form has none, so the field is emptied.
   */
  function handleCustomItem(item: CustomItem, entry?: string) {
    if (mutation.isPending || saleMutation.isPending) return;
    setLines((current) => addCustomLine(current, item));
    noteAdded(item.quantity);
    startNewTicketView();
    leaveInField(entry);
    setCustomOpen(false);
    inputRef.current?.focus();
  }

  /**
   * Opens the manual item form. A price already typed in the scan field
   * (the cashier started with the number, then reached for F2) is carried
   * over, so nothing typed is lost. The code the last add left there is not
   * one: every barcode reads as a price, and the form would open with it.
   */
  function openCustomItem() {
    const typed = scanText.left ? "" : query.trim();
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
   * Adds what the scan field reads as one entry: a PLU or an internal code
   * the cashier typed, or a department key, letters + price (`a1500`): an
   * item without a code, added on the spot with the department's name.
   * Either may take a quantity in front (`3*1234`, `3*a1500`), the
   * register's "×" key, and a `-` in front of it all (`-1234`, `-3*a1500`),
   * the VOID key: the units come off the ticket instead. A `/` with a
   * number (`/10`), the numpad's ÷ key, is the whole-ticket discount as a
   * percent, and a bare `/` takes it off: the same field the discount box
   * takes, filled without reaching for the mouse. A hardware scan comes through here as well, with
   * whatever was typed before it in front of the code, so a typed entry
   * and a scanned one are read by the one parser and cannot drift apart.
   * The field never guesses a name: an unknown code says so instead of
   * adding the closest-sounding product. Names are looked up in the
   * search (F3).
   */
  function submitEntry(text: string): Promise<void> {
    const entry = parseScanEntry(text, departments);
    if (entry.kind === "discount") {
      setDiscountByEntry(entry.percent);
      return Promise.resolve();
    }
    if (entry.kind === "department") {
      const item: CustomItem = {
        name: entry.department.name,
        unitPriceCents: entry.unitPriceCents,
        quantity: entry.quantity,
        ivaRateId: withIvaRate
          ? (entry.department.ivaRateId ?? DEFAULT_IVA_RATE_ID)
          : undefined,
      };
      if (entry.remove) {
        return removeByEntry(text.replace(/^-\s*/, ""), (current) =>
          removeCustomLine(current, item),
        );
      }
      handleCustomItem(item, entry.text);
      return Promise.resolve();
    }
    if (entry.remove) {
      const candidates = lookupCandidates(entry.code);
      return removeByEntry(entry.code, (current) =>
        removeScan(current, candidates, entry.quantity),
      );
    }
    return addByCode(entry.code, entry.quantity);
  }

  /**
   * Enter in the scan field: the text typed there is one entry (a
   * scanner's Enter is taken by useScanner before it gets here), or the
   * entry the last add left there, which adds one more.
   */
  function handleScan(event: React.FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    clearQuery();
    void submitEntry(text);
  }

  /** Esc empties the scan field, the code left there after an add too. */
  function handleQueryKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") clearQuery();
  }

  /**
   * Focus coming back to the scan field (a dialog or the search closing)
   * selects the entry left there again, so the next scan replaces it.
   */
  function handleQueryFocus(event: React.FocusEvent<HTMLInputElement>) {
    if (scanText.left) event.currentTarget.select();
  }

  /** A row chosen in the search: priced by the same lookup as a scan. */
  function handleSearchPick(entry: CatalogEntry) {
    setSearchOpen(false);
    void addByCode(entry.barcode);
  }

  const busy =
    mutation.isPending || saleMutation.isPending || pendingScans > 0;
  // An exchange charges once what comes back is priced, or recorded.
  const exchangeReady = !exchange || credit?.status === "ready";
  // Nothing is billed while the server is unreachable: the request could
  // only fail, and the cashier is better told before pressing than after.
  // Scanning is not held back by it, only by `busy`.
  // A sale without invoice needs no receiver, only a non-empty cart.
  const canSell =
    lines.length > 0 &&
    !globalDiscountInvalid &&
    exchangeReady &&
    !busy &&
    !offline;
  const canInvoice = canSell && invoiceClass !== undefined && receptorReady;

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
    const operationId = invoiceOperation.acquire();
    if (heldByEarlierCharge(operationId)) return;
    setResult(undefined);
    setSaleResult(undefined);
    setInvoicePending(false);
    saleMutation.reset();
    // Same key on a retry, so a factura already authorized for this cart is
    // returned rather than emitted twice.
    mutation.mutate({
      invoiceClass,
      items: cartItems(),
      print,
      operationId,
      // Goods given back without their sale go out as a nota de crédito
      // with this factura only while that is allowed.
      exchange: exchangeForCharge(
        UNLINKED_CREDIT_NOTE_ENABLED
          ? {
              invoiceClass,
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
            }
          : null,
      ),
    });
  }

  function handleSale(print: boolean) {
    if (!canSell) return;
    const operationId = saleOperation.acquire();
    if (heldByEarlierCharge(operationId)) return;
    setResult(undefined);
    setSaleResult(undefined);
    setInvoicePending(false);
    mutation.reset();
    // One key per cart: a retry after a lost response reuses it, so the
    // server can hand back the sale it already recorded instead of a second
    // one (and a second stock decrement).
    saleMutation.mutate({
      items: cartItems(),
      print,
      operationId,
      exchange: exchangeForCharge(null),
    });
  }

  // The search, the manual item form, the help, the latest tickets and a
  // scan that did not go in are modals; a chord meant for one of them must
  // not act on the ticket behind it, and no second modal opens on top of
  // the first.
  const modalOpen =
    searchOpen ||
    customOpen ||
    helpOpen ||
    recentOpen ||
    findOpen ||
    scanFailures.open;
  // Enter belongs to the scanner, so every billing action lives on a chord.
  const billingHotkeys = !modalOpen;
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
  // meaning, or a modal covers the ticket.
  const editing = { yieldToTextEditing: true };
  const canEdit = !busy && !modalOpen;
  useHotkey(EDIT_HOTKEYS.undo, undo, cart.canUndo && canEdit, editing);
  useHotkey(EDIT_HOTKEYS.redo, redo, cart.canRedo && canEdit, editing);
  useHotkey(EDIT_HOTKEYS.redoAlt, redo, cart.canRedo && canEdit, editing);

  /** The row the feedback points at (see LastAdded). */
  const addedLine = lastAdded ? lines.at(-1) : undefined;
  useHotkey(CART_HOTKEYS.customItem, openCustomItem, !busy && !modalOpen);
  useHotkey(CART_HOTKEYS.search, () => setSearchOpen(true), !busy && !modalOpen);
  useHotkey(CART_HOTKEYS.help, () => setHelpOpen(true), !modalOpen);
  // Reading a past ticket touches nothing on the cart, so it stays open to
  // the cashier while a scan or a request is in flight.
  useHotkey(CART_HOTKEYS.recentReceipts, () => setRecentOpen(true), !modalOpen);
  // Like the latest tickets: finding a sale touches nothing on the cart.
  useHotkey(CART_HOTKEYS.returns, () => setFindOpen(true), !modalOpen);
  // A scan goes into the ticket from the scan field, read as if the cashier
  // had typed the code and pressed Enter: the hook has already taken the
  // scanned characters out of the field, so what is left in it (a `3*`, the
  // register's × key, or a typo) goes in front of the code and the whole is
  // submitted through the same parser as a typed entry. The code the last
  // add left there is selected (see leaveInField), so the scan replaced it
  // and nothing of it is left. addByCode queues the code behind any lookup
  // in flight and drops it while a ticket is being billed. Where else a
  // scan goes in, and where it is refused, is routeScan's.
  useScanner((code, target) => {
    // Not while a scan that did not go in is on screen: the cashier has to
    // see it first. The hook stays on so the scanner's Enter cannot close
    // the dialog; what is read meanwhile is only counted, so the dialog can
    // say those items did not go in either. A scan read before the dialog
    // opened (queued behind a slow lookup) still goes in: that item was
    // already bagged, and dropping it would leave it uncharged.
    if (scanFailuresOpen.current) {
      setScanFailures((current) => ({
        ...current,
        ignoredScans: current.ignoredScans + 1,
      }));
      return;
    }
    const dialog: RegisterDialog | undefined = helpOpen
      ? "help"
      : customOpen
        ? "customItem"
        : searchOpen
          ? "search"
          : recentOpen
            ? "recentReceipts"
            : undefined;
    const scanField = inputRef.current;
    const route = routeScan(
      code,
      dialog,
      scanField !== null && target === scanField
        ? "scanField"
        : target !== null && isTextTarget(target)
          ? "textField"
          : "other",
    );
    if (route.kind === "refused") {
      // F3 takes scans itself. If one reaches the register while the
      // palette is opening, keep the same guard as for F1, F2 and F4.
      // The scanner's Enter must never submit a manual item or activate
      // a button in a dialog. In another text field
      // (the discount, the receiver's CUIT) the hook took the code back out
      // of it; the focus goes to the scan field first, so the scan again
      // goes in, and the notice gives the focus back there when it closes.
      if (route.cause === "field") scanField?.focus();
      failScan(route.message, route.cause);
      return;
    }
    if (route.kind === "entry" && scanField !== null) {
      const text = scanField.value + code;
      clearQuery();
      void submitEntry(text);
      return;
    }
    // With the focus on the page or a button, the code goes in alone: what
    // the scan field holds was not typed for it. The focus goes back to the
    // scan field, where the next scan and Enter belong.
    scanField?.focus();
    void submitEntry(code);
  });

  // A ticket's units may start an exchange, but not while a ticket is being
  // charged (the exchange would change under it), nor over an exchange
  // whose return was sent and may be recorded, waiting for its sale.
  const exchangeStart =
    mutation.isPending ||
    saleMutation.isPending ||
    exchange?.attempt ||
    exchange?.returned
      ? undefined
      : startExchange;
  const itemCount = lines.reduce((count, line) => count + line.quantity, 0);
  const hasDiscounts =
    totals.productDiscountCents > 0 || totals.globalDiscountCents > 0;

  return (
    <>
      <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row">
        {/* The ticket: the customer's side of the screen. Nothing here says
            how to run the register; that is behind F1. */}
        <section
          aria-label="Ticket"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {exchange && credit && (
            <ExchangePanel
              exchange={exchange}
              credit={credit}
              returnState={exchangeReturnState}
              disabled={busy}
              chargedBefore={chargedBefore}
              onCancel={cancelExchange}
              onEndWithoutSale={endExchangeWithoutSale}
              onCloseCharged={closeChargedExchange}
            />
          )}
          {lines.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 p-8 text-center">
              <p className="text-2xl font-medium text-muted-foreground">
                {exchange ? "Lo que se lleva" : "Ticket vacío"}
              </p>
              <p className="text-sm text-muted-foreground">
                {exchange
                  ? "Escaneá lo que se lleva el cliente a cambio."
                  : "Escaneá el primer producto."}
              </p>
            </div>
          ) : (
            <CartTable
              lines={lines}
              promotionNames={promotionNames}
              addedLine={addedLine}
              addedSeq={lastAdded?.seq}
              withIvaRate={withIvaRate}
              globalDiscountApplied={globalDiscountPercent !== undefined}
              lastRowRef={lastRowRef}
              onQuantityChange={changeQuantity}
            />
          )}
        </section>

        {/* The register: the total, big, and under it the cashier's tools. */}
        <aside
          aria-label="Caja"
          className="flex w-full shrink-0 flex-col gap-4 border-t bg-muted/30 p-4 lg:w-96 lg:overflow-y-auto lg:border-t-0 lg:border-l xl:w-[26rem]"
        >
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
                {balanceCents === undefined
                  ? "Total"
                  : balanceCents > 0
                    ? "A cobrar"
                    : balanceCents < 0
                      ? "A devolver"
                      : "Sin diferencia"}
              </span>
              <span className="text-sm tabular-nums text-muted-foreground">
                {itemCount} artículo{itemCount === 1 ? "" : "s"}
              </span>
            </div>
            <p className="text-right text-5xl font-bold tabular-nums tracking-tight">
              {formatCents(
                balanceCents === undefined
                  ? totals.totalCents
                  : Math.abs(balanceCents),
              )}
            </p>
            {/*
              The customer reads this from the other side of the counter, so
              a discount is not a grey footnote: the subtotal is struck
              through and each discount is a green line in the size of the
              cart's text, with the percent in front for the global one.
            */}
            {hasDiscounts && (
              <div className="mt-1 flex flex-col gap-1 text-base tabular-nums">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Subtotal</span>
                  <span className="line-through">
                    {formatCents(totals.listCents)}
                  </span>
                </div>
                {totals.productDiscountCents > 0 && (
                  <DiscountRow
                    label="Descuentos por producto"
                    cents={totals.productDiscountCents}
                  />
                )}
                {totals.globalDiscountCents > 0 && (
                  <DiscountRow
                    label={`Descuento ${globalDiscountPercent}%`}
                    cents={totals.globalDiscountCents}
                  />
                )}
              </div>
            )}
            {/* An exchange: what the customer takes, less what they gave
                back, is the amount above. */}
            {exchange && (
              <div className="mt-1 flex flex-col gap-1 text-base tabular-nums">
                <div className="flex items-center justify-between">
                  <span>Lleva</span>
                  <span>{formatCents(totals.totalCents)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Devuelve</span>
                  <span>
                    {credit?.status === "ready"
                      ? `−${formatCents(credit.totalCents)}`
                      : "…"}
                  </span>
                </div>
              </div>
            )}
          </div>

          <Separator />

          <div className="flex flex-col gap-2">
            <form onSubmit={handleScan} className="flex gap-2">
              <Input
                ref={inputRef}
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleQueryKeyDown}
                onFocus={handleQueryFocus}
                // A code left there after an add is not the cashier's
                // typing: Ctrl+Z still undoes the ticket, not the field.
                data-not-typed={scanText.left ? "" : undefined}
                placeholder="Código de barras"
                autoComplete="off"
                aria-label="Código de barras"
                className="h-10 text-base"
              />
              <Button type="submit" size="lg" className="h-10">
                Agregar
              </Button>
            </form>
            {scanError ? (
              <p className="min-h-5 text-sm text-destructive">{scanError}</p>
            ) : (
              // Announced even when the ticket is long and its last row has
              // scrolled out of view.
              <p role="status" aria-live="polite" className="min-h-5 text-sm">
                {pendingScans > 0
                  ? "Buscando en el catálogo…"
                  : lastRemoved
                    ? (
                      <>
                        Se quitó{" "}
                        {lastRemoved.removed > 1 && `${lastRemoved.removed} × `}
                        <span className="font-medium">{lastRemoved.name}</span>
                        <span className="text-muted-foreground">
                          {" "}
                          ·{" "}
                          {lastRemoved.remaining > 0
                            ? `quedan ${lastRemoved.remaining} en el ticket`
                            : "ya no está en el ticket"}
                        </span>
                      </>
                    )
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
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={toggleCustomItem}
                title={`Ítem fuera del catálogo (${customHotkeyLabel})`}
              >
                <PencilLine />
                Ítem manual
                <Kbd>{customHotkeyLabel}</Kbd>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setSearchOpen(true)}
                title={`Buscar por nombre o código (${searchHotkeyLabel})`}
              >
                <Search />
                Buscar
                <Kbd>{searchHotkeyLabel}</Kbd>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRecentOpen(true)}
                title={`Últimos tickets: reimprimir o ver el total (${recentHotkeyLabel})`}
              >
                <History />
                Últimos tickets
                <Kbd>{recentHotkeyLabel}</Kbd>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setFindOpen(true)}
                title={`Devolver o cambiar algo de una venta anterior (${returnsHotkeyLabel})`}
              >
                <RotateCcw />
                Devolución
                <Kbd>{returnsHotkeyLabel}</Kbd>
              </Button>
              <div className="ml-auto flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!cart.canUndo || busy}
                  onClick={undo}
                  aria-label="Deshacer el último cambio del ticket"
                  title={`Deshacer (${undoHotkeyLabel})`}
                >
                  <Undo2 />
                  <Kbd>{undoHotkeyLabel}</Kbd>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!cart.canRedo || busy}
                  onClick={redo}
                  aria-label="Rehacer el cambio deshecho del ticket"
                  title={`Rehacer (${redoHotkeyLabel})`}
                >
                  <Redo2 />
                  <Kbd>{redoHotkeyLabel}</Kbd>
                </Button>
              </div>
            </div>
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
          </div>

          <Separator />

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="global-discount"
                className="text-sm text-muted-foreground"
              >
                Descuento global % (ej. efectivo)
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
            {globalDiscountInvalid && (
              <p className="text-sm text-destructive">
                El descuento global debe ser un entero entre 1 y 99.
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">
                {balanceCents !== undefined && balanceCents < 0
                  ? "Se devuelve en"
                  : exchange
                    ? "Paga la diferencia con"
                    : "Medio de pago"}
              </span>
              <div
                role="radiogroup"
                aria-label="Medio de pago"
                className="flex flex-wrap justify-end gap-1"
              >
                {PAYMENT_METHODS.map((method) => {
                  const checked = (lockedPaymentMethod ?? paymentMethod) === method;
                  return (
                    <Button
                      key={method}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      size="sm"
                      variant={checked ? "default" : "outline"}
                      disabled={lockedPaymentMethod !== undefined}
                      onClick={() => setPaymentMethod(method)}
                    >
                      {paymentMethodLabel(method)}
                    </Button>
                  );
                })}
              </div>
            </div>
            {lockedPaymentMethod !== undefined && (
              <p className="text-xs text-muted-foreground">
                Es el medio en que salió la devolución del cambio, así la
                diferencia queda en él.
              </p>
            )}
            {invoiceClass && classes.length > 1 && (
              <>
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
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            {invoiceClass && (
              <>
                <Button
                  size="lg"
                  className="h-auto min-h-11 min-w-0 flex-col gap-1 py-1.5 text-center whitespace-normal"
                  disabled={!canInvoice}
                  onClick={() => handleInvoice(false)}
                  title={createHotkeyLabel}
                >
                  {mutation.isPending
                    ? "Facturando…"
                    : `Facturar (${invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[invoiceClass])})`}
                  <Kbd>{createHotkeyLabel}</Kbd>
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  className="h-auto min-h-11 min-w-0 flex-col gap-1 py-1.5 text-center whitespace-normal"
                  disabled={!canInvoice}
                  onClick={() => handleInvoice(true)}
                  title={printHotkeyLabel}
                >
                  Facturar e imprimir
                  <Kbd>{printHotkeyLabel}</Kbd>
                </Button>
              </>
            )}
            <Button
              size="lg"
              variant={issuer ? "secondary" : "default"}
              className="h-auto min-h-11 min-w-0 flex-col gap-1 py-1.5 text-center whitespace-normal"
              disabled={!canSell}
              onClick={() => handleSale(false)}
              title={saleHotkeyLabel}
            >
              {saleMutation.isPending ? "Registrando…" : "Ticket"}
              <Kbd>{saleHotkeyLabel}</Kbd>
            </Button>
            <Button
              size="lg"
              variant="secondary"
              className="h-auto min-h-11 min-w-0 flex-col gap-1 py-1.5 text-center whitespace-normal"
              disabled={!canSell}
              onClick={() => handleSale(true)}
              title={salePrintHotkeyLabel}
            >
              Ticket e imprimir
              <Kbd>{salePrintHotkeyLabel}</Kbd>
            </Button>
          </div>

          {!issuer && (
            <p className="text-sm text-muted-foreground">
              {isAdmin ? (
                <>
                  Para emitir facturas,{" "}
                  <Link to="/settings" className="underline underline-offset-4">
                    configurá ARCA
                  </Link>
                  .
                </>
              ) : (
                "Para emitir facturas, pedile a un administrador que configure ARCA."
              )}
            </p>
          )}
          {offline && lines.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Sin conexión: facturar y registrar la venta se habilitan cuando
              vuelva. Mientras tanto se puede seguir escaneando.
            </p>
          )}
          {mutation.isError && (
            <BillingError error={mutation.error} />
          )}
          {saleMutation.isError && (
            <BillingError error={saleMutation.error} />
          )}

          {/* Before the sale's card, so with "e imprimir" the return's
              ticket comes out first. */}
          {exchangeOutcome && (
            <ReturnResult
              result={exchangeOutcome.returned}
              original={exchangeOutcome.original}
              business={businessInfo(settings)}
              issuer={issuer}
              printOnMount={printRequested && exchangeOutcome.appliedToSale}
              appliedToSale={exchangeOutcome.appliedToSale}
            />
          )}

          {result && settings.configured && (
            <InvoiceResult
              result={result}
              settings={settings}
              printOnMount={printRequested}
            />
          )}

          {saleResult && (
            <SaleResult
              sale={saleResult}
              invoicePending={invoicePending}
              business={businessInfo(settings)}
              printOnMount={printRequested}
            />
          )}
        </aside>
      </div>

      <ProductSearchPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        catalog={catalog}
        scanTemplates={scanFailures.open ? undefined : scaleTemplates ?? []}
        onPick={handleSearchPick}
        returnFocusTo={inputRef}
      />

      <Dialog
        open={customOpen}
        onOpenChange={(open) => {
          if (!open) closeCustomItem();
        }}
      >
        <DialogContent className="sm:max-w-xl" finalFocus={inputRef}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PencilLine className="size-4" />
              Ítem manual
            </DialogTitle>
            <DialogDescription>
              Un ítem fuera del catálogo; no se guarda en él.
            </DialogDescription>
          </DialogHeader>
          <CustomItemForm
            id="custom-item-form"
            initialPrice={customInitialPrice}
            defaultName={departments[0]?.name ?? DEFAULT_CUSTOM_ITEM_NAME}
            withIvaRate={withIvaRate}
            onAdd={handleCustomItem}
            onCancel={closeCustomItem}
          />
        </DialogContent>
      </Dialog>

      <RegisterHelpDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        invoicingEnabled={!!issuer}
        departments={departments}
        returnFocusTo={inputRef}
      />

      <ScanErrorDialog
        open={scanFailures.open}
        failures={scanFailures.messages}
        lookupFailed={scanFailures.lookupFailed}
        ignoredScans={scanFailures.ignoredScans}
        onClose={closeScanFailures}
      />

      <RecentReceiptsDialog
        open={recentOpen}
        onOpenChange={setRecentOpen}
        business={businessInfo(settings)}
        issuer={issuer}
        onExchange={exchangeStart}
        returnFocusTo={inputRef}
      />

      <FindSaleDialog
        open={findOpen}
        onOpenChange={setFindOpen}
        business={businessInfo(settings)}
        issuer={issuer}
        catalog={catalog}
        canReturnWithoutSale={isAdmin}
        onExchange={exchangeStart}
        returnFocusTo={inputRef}
      />
    </>
  );
}

/**
 * Why a factura or a sale did not go through. A failure of the link comes
 * with what the cashier must know about the cart still on the screen.
 */
function BillingError({ error }: { error: unknown }) {
  return (
    <div className="space-y-1 text-sm break-words text-destructive" role="alert">
      <p>{requestErrorMessage(error)}</p>
      {isConnectionError(error) && <p>{UNCONFIRMED_SALE_ADVICE}</p>}
    </div>
  );
}

/**
 * The non-fiscal sale just recorded. With `printOnMount` its ticket prints as
 * soon as it shows; otherwise the print button is there if the customer asks.
 */
function SaleResult({
  sale,
  invoicePending = false,
  business,
  printOnMount = false,
}: {
  sale: CreateSaleResult;
  /** The sale is a cart whose factura ended without ARCA's answer. */
  invoicePending?: boolean;
  business: BusinessInfo;
  printOnMount?: boolean;
}) {
  const printable: PrintableSale = {
    createdAt: sale.createdAt,
    amount: sale.totalCents / 100,
    ...printableLines(sale.items, sale.globalDiscountPercent),
    lookupCode: ticketLookupCode("sale", sale.createdAt),
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Resultado
          {invoicePending ? (
            <Badge className="bg-orange-600/15 text-orange-700 dark:bg-orange-400/15 dark:text-orange-400">
              Factura pendiente
            </Badge>
          ) : (
            <Badge className="bg-amber-600/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400">
              Sin factura
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p>Venta registrada · {formatCents(sale.totalCents)}</p>
        {invoicePending && (
          <p className="text-orange-700 dark:text-orange-400">
            ARCA no respondió, así que la venta quedó guardada como ticket
            y podés seguir cobrando. Cuando vuelva la conexión, abrí{" "}
            <span className="font-medium">Últimos tickets</span> y tocá{" "}
            <span className="font-medium">Reintentar factura</span>: si ARCA
            llegó a autorizarla se recupera esa, no se emite otra.
          </p>
        )}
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
 * Where the ticket lives once this card is gone (a reload, the next sale):
 * the latest tickets dialog (F4) and the history page. A rejected attempt
 * is recorded too, but there is nothing to reprint.
 */
function HistoryHint({ reprintable }: { reprintable: boolean }) {
  return (
    <p className="text-xs text-muted-foreground">
      Este resultado desaparece con la próxima venta;{" "}
      {reprintable
        ? "el comprobante queda guardado"
        : "el intento queda registrado"}{" "}
      en <span className="font-medium">Últimos tickets</span> y en{" "}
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

/** Stable empty list so the register does not rebuild on every render. */
const EMPTY_PROMOTIONS: Promotion[] = [];

interface ScanFailures {
  open: boolean;
  /** Why each scan did not go in, oldest first. */
  messages: string[];
  /**
   * Whether the lookup failed for one of them, rather than the scan being
   * read outside the scan field (see ScanErrorDialog).
   */
  lookupFailed: boolean;
  /** Scans read while the dialog was open, which were not taken. */
  ignoredScans: number;
}

const NO_SCAN_FAILURES: ScanFailures = {
  open: false,
  messages: [],
  lookupFailed: false,
  ignoredScans: 0,
};

/**
 * One discount under the total, for the customer to see: green, bold and
 * as big as the cart's text, with the amount taken off on the right.
 */
function DiscountRow({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-md bg-emerald-600/10 px-2 py-1 text-lg font-semibold text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-400">
      <span>{label}</span>
      {/* The amount never leaves the row: a long label wraps under it. */}
      <span className="ml-auto shrink-0">−{formatCents(cents)}</span>
    </div>
  );
}

/**
 * How long after its return was sent an exchange may be dropped, once the
 * server says nothing is stored under its key: by then a request whose
 * answer was lost has either landed or given up.
 */
const RETURN_SETTLE_MS = 2 * 60_000;

/**
 * Whether `ms` have passed since `at` (undefined: nothing to wait for). A
 * timer says so when the time comes, so the clock is not read while
 * rendering.
 */
function useElapsed(at: number | undefined, ms: number): boolean {
  const [elapsedFor, setElapsedFor] = useState<number | undefined>();
  useEffect(() => {
    if (at === undefined) return;
    const timer = setTimeout(
      () => setElapsedFor(at),
      Math.max(0, at + ms - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [at, ms]);
  return at !== undefined && elapsedFor === at;
}

/**
 * The units an exchange gives back, on top of the ticket, so the customer
 * sees them credited line by line against what they take. Until the
 * return is sent the exchange can be dropped and nothing of it happened;
 * once sent, only when the server confirms it was not recorded (charging
 * again is always safe: it replays it); once recorded, only the new sale
 * is missing, or the cashier ends it as a plain return and refunds it all.
 */
function ExchangePanel({
  exchange,
  credit,
  returnState,
  disabled,
  chargedBefore,
  onCancel,
  onEndWithoutSale,
  onCloseCharged,
}: {
  exchange: Exchange;
  credit: ExchangeCredit;
  /** What the server holds for a return sent without an answer (see returnStateByOperation). */
  returnState: "recorded" | "pending" | "none" | undefined;
  /** A charge or a scan is in flight. */
  disabled: boolean;
  /**
   * What became of the new sale's charge, sent without an answer (see
   * Exchange.charge). While it is recorded or may still be, ending the
   * exchange would say to refund what the customer already paid with.
   */
  chargedBefore: EarlierCharge | undefined;
  onCancel: () => void;
  onEndWithoutSale: () => void;
  onCloseCharged: () => void;
}) {
  const { attempt, returned } = exchange;
  const original = exchangeOriginal(exchange);
  const creditNote = returned?.creditNote;
  const returnSettled = useElapsed(
    returned ? undefined : attempt?.at,
    RETURN_SETTLE_MS,
  );
  const settled = returnState === "none" && returnSettled;
  const cancellable = !attempt || settled;
  const saleUnsettled = chargedBefore === "unsettled";
  return (
    <div className="shrink-0 border-b bg-sky-600/5 p-4 dark:bg-sky-400/5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Badge className="bg-sky-600/15 text-sky-700 dark:bg-sky-400/15 dark:text-sky-400">
          <ArrowLeftRight />
          Cambio
        </Badge>
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {original ? (
            <>
              Devuelve de {original.title}
              {original.voucher && (
                <span className="font-mono"> {original.voucher}</span>
              )}{" "}
              · {formatTimestamp(original.createdAt)}
            </>
          ) : (
            "Devuelve sin comprobante, al precio acordado"
          )}
        </span>
        {returned && chargedBefore === "recorded" ? (
          <Button size="sm" disabled={disabled} onClick={onCloseCharged}>
            Cerrar el cambio
          </Button>
        ) : returned ? (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || saleUnsettled}
            onClick={onEndWithoutSale}
            title={
              saleUnsettled
                ? "La venta pudo haberse registrado: volvé a cobrar el ticket como estaba, o esperá a que se confirme"
                : `Deja solo la devolución: hay que reintegrar ${formatCents(returned.totalCents)}`
            }
          >
            Terminar sin cambio
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || !cancellable}
            onClick={onCancel}
          >
            <X />
            Cancelar cambio
          </Button>
        )}
      </div>
      {credit.status === "loading" && (
        <p className="mt-2 text-sm text-muted-foreground">
          Cargando lo que se devuelve…
        </p>
      )}
      {credit.status === "unavailable" && (
        <p className="mt-2 text-sm text-destructive">
          {credit.reason} Cancelá el cambio y empezalo de nuevo desde el
          ticket.
        </p>
      )}
      {credit.status === "ready" && (
        <ul className="mt-2 flex max-h-32 flex-col gap-1 overflow-y-auto text-base">
          {credit.lines.map((line, index) => (
            <li key={index} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 break-words">
                {line.quantity} × {line.name}
              </span>
              <span className="shrink-0 tabular-nums">
                −{formatCents(line.refundCents)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {returned && chargedBefore === "recorded" && (
        <p className="mt-2 text-sm font-medium">
          Este cambio ya se cobró: la venta quedó registrada aunque no llegó
          la respuesta, y está en Últimos tickets. No reintegres la
          devolución ni cobres otra venta con ella: cerrá el cambio (el
          ticket en pantalla se vacía).
        </p>
      )}
      {returned && chargedBefore === "unsettled" && (
        <p className="mt-2 text-sm font-medium">
          Todavía no se sabe si el cobro de este cambio quedó registrado.
          Volvé a cobrar el ticket como estaba (no se repite) o esperá un
          momento.
        </p>
      )}
      {returned && chargedBefore === "unconfirmed" && (
        <p className="mt-2 text-sm font-medium text-destructive">
          ARCA nunca confirmó la factura con la que se mandó a cobrar este
          cambio. No quedó ninguna venta registrada: antes de volver a
          cobrar, revisá en ARCA si esa factura se emitió.
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        {returned
          ? `${
              creditNote
                ? `${invoiceClassLabel(creditNote.voucherType)} ${formatVoucher(creditNote.pointOfSale, creditNote.voucherNumber)} emitida`
                : "Devolución registrada"
            }: falta cobrar lo que se lleva.`
          : attempt
            ? returnState === "recorded"
              ? "La devolución quedó registrada aunque no llegó la respuesta: volvé a cobrar para terminar el cambio, no se repite."
              : returnState === "pending"
                ? "ARCA todavía no confirmó la nota de crédito: volvé a cobrar, se consulta antes de emitir otra."
                : settled
                  ? "La devolución no llegó a registrarse: volvé a cobrar, o cancelá el cambio."
                  : "No se sabe si la devolución se registró: volvé a cobrar, si ya estaba no se repite."
            : `Al cobrar se registra ${
                !("ref" in exchange)
                  ? UNLINKED_CREDIT_NOTE_ENABLED
                    ? "la nota de crédito (al facturar) o la devolución sin factura (con ticket)"
                    : "la devolución sin factura"
                  : exchange.ref.kind === "invoice"
                    ? "la nota de crédito"
                    : "la devolución sin factura"
              } de lo devuelto, que ${
                exchange.restock ? "vuelve al stock" : "no vuelve al stock"
              }, y después lo que se lleva.`}
      </p>
    </div>
  );
}

/**
 * The description the manual item form starts with when the shop has no
 * department keys (with keys, it is the first department: a loose "grocery"
 * item whose price the cashier reads off the product).
 */
const DEFAULT_CUSTOM_ITEM_NAME = "Varios";

/** Select once on mount so returning from a scan warning keeps the cashier's selection. */
function selectInitialDescription(field: HTMLInputElement | null) {
  field?.select();
}

/**
 * Price (+ quantity, and the IVA rate when it matters) and a description for
 * an item that is not in the catalog: a service, an odd product, a bag.
 * Shown in a dialog over the ticket. Enter in any field adds it; Escape
 * returns to the scanner. Nothing here is saved to the catalog — a
 * recurring item belongs there, with a code.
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
      className="flex flex-col gap-3"
      aria-label="Ítem manual"
    >
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
        <Field>
          <FieldLabel htmlFor="custom-name">Descripción</FieldLabel>
          <Input
            id="custom-name"
            ref={selectInitialDescription}
            autoFocus
            data-restore-on-scan=""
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
    voucherType: result.voucherType,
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
    ...printableLines(result.items, result.globalDiscountPercent),
    lookupCode: ticketLookupCode("invoice", result.createdAt),
  };
}

/**
 * The factura just emitted (or the rejected attempt): its number, amounts,
 * CAE, ARCA's messages and the print button.
 */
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
