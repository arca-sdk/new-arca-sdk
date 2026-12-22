import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvex } from "convex/react";
import { ArrowLeftRight, Minus, PackageX, Plus, Search, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import type { BusinessInfo } from "@arca-sdk/print/lib/receipt";
import {
  CREDIT_NOTE_TYPE_BY_CLASS,
  invoiceClassLabel,
  PAYMENT_METHODS,
  paymentMethodLabel,
  type PaymentMethod,
} from "@arca-sdk/core/invoice";
import {
  centsToPriceInput,
  formatCents,
  localUtcOffsetMinutes,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import { ProductSearchPalette } from "#/components/product-search-palette.tsx";
import { ReturnResult } from "#/components/return-dialog.tsx";
import type { Issuer } from "#/lib/receipts.ts";
import { resolveScan, scanLookup, scannedLine } from "#/lib/barcodes";
import type { CatalogIndexState } from "#/lib/catalog-index.ts";
import {
  FISCAL_DEADLINE_MS,
  SALE_DEADLINE_MS,
  isConnectionError,
  requestErrorMessage,
  useServerRequest,
} from "#/lib/connection.ts";
import type { Exchange, UnlinkedReturnLine } from "#/lib/returns.ts";
import { UNLINKED_CREDIT_NOTE_ENABLED } from "#/lib/unlinked-return.ts";
import { useScanner } from "#/lib/use-scanner.ts";
import {
  createUnlinkedReturn,
  type CreateReturnResult,
} from "#/server/functions";

/** A product on the return, with what it sells for today and the price as typed. */
interface Line {
  /** The code scanned: a scale label keeps its own (it carries the amount). */
  barcode: string;
  name: string;
  quantity: number;
  /** What one unit sells for today: the most it may be returned at. */
  todayCents: number;
  /** The price agreed per unit, as typed. */
  price: string;
}

/**
 * A return without its sale: goods a customer brings back whose ticket
 * nobody could find (see FindSaleDialog). Only an admin may make one, at
 * today's price or less: the cashier scans each unit or finds the product
 * by name, and its price starts at what it sells for today and can only be
 * lowered (a return nobody can trace refunds at most what the goods are
 * worth now). It goes out as a devolución sin factura or, with
 * `onExchange`, toward new items on the register; while
 * UNLINKED_CREDIT_NOTE_ENABLED is on, also as a nota de crédito that
 * adjusts the last days' sales (ARCA takes a period in place of the
 * factura).
 */
export function UnlinkedReturnDialog({
  open,
  onOpenChange,
  business,
  issuer,
  catalog,
  initialCode,
  onExchange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  business: BusinessInfo;
  issuer: Issuer | undefined;
  catalog: CatalogIndexState;
  /** A product's code the return starts with one unit of: the one searched. */
  initialCode?: string;
  onExchange?: (exchange: Exchange) => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  /**
   * A return sent whose answer is not in yet, or never came. Closing now
   * would drop the key a retry replays it by, and the same goods scanned
   * again would be given back a second time: nothing here says they were,
   * unlike a ticket, which shows what it already gave back. So the dialog
   * stays until the answer lands.
   */
  const [unsettled, setUnsettled] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !unsettled) onOpenChange(next);
      }}
    >
      {/* Opens on itself, like the return of a ticket: a scanner's Enter
          on a focused control would press it. */}
      <DialogContent
        ref={popupRef}
        initialFocus={popupRef}
        className="top-[10%] max-h-[80dvh] -translate-y-0 gap-3 overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PackageX className="size-4" />
            Devolución sin comprobante
          </DialogTitle>
          <DialogDescription>
            Escaneá lo que trae el cliente. Se devuelve al precio de hoy, o a
            uno menor si lo bajás.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <UnlinkedReturnForm
            business={business}
            issuer={issuer}
            catalog={catalog}
            initialCode={initialCode}
            onClose={() => onOpenChange(false)}
            onUnsettled={setUnsettled}
            onExchange={onExchange}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function UnlinkedReturnForm({
  business,
  issuer,
  catalog,
  initialCode,
  onClose,
  onUnsettled,
  onExchange,
}: {
  business: BusinessInfo;
  issuer: Issuer | undefined;
  catalog: CatalogIndexState;
  initialCode?: string;
  onClose: () => void;
  /** Told while a return was sent and its answer is not known (see UnlinkedReturnDialog). */
  onUnsettled: (unsettled: boolean) => void;
  onExchange?: (exchange: Exchange) => void;
}) {
  const convex = useConvex();
  const { data: templates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  const [lines, setLines] = useState<Line[]>([]);
  const [restock, setRestock] = useState(true);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [note, setNote] = useState<{ message: string; error: boolean }>();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [result, setResult] = useState<CreateReturnResult | undefined>();
  const [printRequested, setPrintRequested] = useState(false);
  /**
   * Scanned codes being looked up (on the server, while the catalog copy
   * loads). The return is not sent until they land: a line arriving after
   * it would change the lines, and with them the key a retry replays it by.
   */
  const [lookups, setLookups] = useState(0);
  const priceRef = useRef<HTMLInputElement>(null);

  /** The issuer's own class (C for a Monotributista, B for a Responsable Inscripto), to a consumidor final. */
  const invoiceClass = issuer?.invoiceClasses[0];

  const priced = lines.map((line) => {
    const cents = parsePriceToCents(line.price);
    const valid = cents !== undefined && cents > 0 && cents <= line.todayCents;
    return { ...line, cents: valid ? cents : undefined };
  });
  const ready = priced.length > 0 && priced.every((line) => line.cents !== undefined);
  const totalCents = priced.reduce(
    (sum, line) => sum + (line.cents ?? 0) * line.quantity,
    0,
  );
  const items: UnlinkedReturnLine[] = priced.map((line) => ({
    barcode: line.barcode,
    name: line.name,
    quantity: line.quantity,
    unitPriceCents: line.cents ?? 0,
  }));

  // One key per return as it will be sent, whichever kind it goes out as:
  // a nota de crédito whose answer was lost and a devolución pressed after
  // it are the same return, and the server replays the first rather than
  // recording the goods twice (see createUnlinkedReturn). An exchange
  // carries the key too. Keyed on the lines as held (a new array only when
  // they change); the refund method is not fiscal, so changing it keeps it.
  const operation = useOperationId([lines, restock]);
  const { offline, send } = useServerRequest();

  const mutation = useMutation({
    mutationFn: ({
      fiscal,
      operationId,
    }: {
      fiscal: boolean;
      operationId: string;
      print: boolean;
    }) =>
      send(
        () =>
          createUnlinkedReturn({
            data: {
              items: items.map(({ barcode, quantity, unitPriceCents }) => ({
                barcode,
                quantity,
                unitPriceCents,
              })),
              restock,
              paymentMethod,
              creditNote: fiscal && invoiceClass ? { invoiceClass } : undefined,
              operationId,
              utcOffsetMinutes: localUtcOffsetMinutes(),
            },
          }),
        fiscal ? FISCAL_DEADLINE_MS : SALE_DEADLINE_MS,
      ),
    onSuccess: (recorded, { print }) => {
      setResult(recorded);
      setPrintRequested(print);
      // A rejected nota de crédito recorded nothing: the next try is new.
      operation.clear();
    },
  });

  // As in the return of a ticket: once sent, what makes up the key stays as
  // it was until the answer lands (a retry replays it), and a recorded
  // return is not edited into a second one.
  const locked =
    result !== undefined && result.creditNote?.status !== "rejected";
  const unconfirmed = mutation.isError && isConnectionError(mutation.error);
  const frozen = locked || mutation.isPending || unconfirmed;
  const unsettled = mutation.isPending || unconfirmed;
  const reportUnsettled = useEffectEvent(onUnsettled);
  useEffect(() => {
    reportUnsettled(unsettled);
    return () => reportUnsettled(false);
  }, [unsettled]);

  /**
   * One unit of the product `code` names, at today's price: on its line if
   * it is there, on a new one if not. Resolved like a scan on the register.
   */
  async function addCode(code: string) {
    if (frozen) {
      setNote({ message: `No se agregó ${code}: la devolución ya se envió.`, error: true });
      return;
    }
    setLookups((count) => count + 1);
    try {
      const { barcodes } = scanLookup(code, templates ?? []);
      const products = catalog.products;
      const found = products
        ? barcodes.flatMap((barcode) => products.get(barcode) ?? [])
        : await convex.query(api.products.productsByBarcodes, { barcodes });
      const resolved = resolveScan(code, templates ?? [], found);
      if (!resolved) {
        setNote({ message: `${code} no está en el catálogo.`, error: true });
        return;
      }
      const scanned = scannedLine(code, resolved.product, resolved.scale);
      setResult(undefined);
      setLines((current) => {
        const index = current.findIndex((line) => line.barcode === scanned.barcode);
        if (index < 0) {
          return [
            ...current,
            {
              barcode: scanned.barcode,
              name: scanned.name,
              quantity: 1,
              todayCents: scanned.unitPriceCents,
              price: centsToPriceInput(scanned.unitPriceCents),
            },
          ];
        }
        return current.map((line, at) =>
          at === index ? { ...line, quantity: line.quantity + 1 } : line,
        );
      });
      setNote({ message: `Vuelve ${scanned.name}`, error: false });
    } catch (error) {
      setNote({
        message: `No se agregó ${code}: ${(error as Error).message}`,
        error: true,
      });
    } finally {
      setLookups((count) => count - 1);
    }
  }

  useScanner((code) => void addCode(code));

  // The product searched before coming here starts on the return: once,
  // when the scale layouts are in.
  const startedWith = useRef(false);
  const startWith = useEffectEvent((code: string) => void addCode(code));
  useEffect(() => {
    if (!initialCode || startedWith.current || templates === undefined) return;
    startedWith.current = true;
    startWith(initialCode);
  }, [initialCode, templates]);

  function setLine(index: number, update: (line: Line) => Line | undefined) {
    setResult(undefined);
    setLines((current) =>
      current.flatMap((line, at) => {
        if (at !== index) return [line];
        const next = update(line);
        return next ? [next] : [];
      }),
    );
  }

  function submit(fiscal: boolean, print: boolean) {
    if (!ready || lookups > 0 || mutation.isPending || offline) return;
    setResult(undefined);
    mutation.mutate({
      fiscal,
      print,
      operationId: operation.acquire(),
    });
  }

  function exchange() {
    if (!onExchange || !ready || lookups > 0 || frozen) return;
    onExchange({
      unlinked: items,
      restock,
      // A return already sent from here, whose answer did not come back,
      // is the one the register replays.
      returnOperationId: operation.acquire(),
    });
  }

  const canSubmit =
    ready && lookups === 0 && !mutation.isPending && !locked && !offline;
  const creditNoteLabel =
    UNLINKED_CREDIT_NOTE_ENABLED && invoiceClass
      ? invoiceClassLabel(CREDIT_NOTE_TYPE_BY_CLASS[invoiceClass])
      : undefined;

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={frozen}
          onClick={() => setPaletteOpen(true)}
        >
          <Search />
          Buscar por nombre
        </Button>
        {note && (
          <p
            role="status"
            aria-live="polite"
            className={note.error ? "text-destructive" : "text-muted-foreground"}
          >
            {note.message}
          </p>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="text-muted-foreground">Todavía no se escaneó nada.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Producto</TableHead>
              <TableHead className="text-center">Cant.</TableHead>
              <TableHead className="text-right">Precio unit.</TableHead>
              <TableHead className="text-right">Subtotal</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {priced.map((line, index) => (
              <TableRow key={line.barcode}>
                <TableCell className="font-medium whitespace-normal break-words">
                  {line.name}
                </TableCell>
                <TableCell>
                  <div className="flex items-center justify-center gap-1">
                    <Button
                      variant="outline"
                      size="icon-xs"
                      aria-label={`Una unidad menos de ${line.name}`}
                      disabled={line.quantity <= 1 || frozen}
                      onClick={() =>
                        setLine(index, (current) => ({
                          ...current,
                          quantity: current.quantity - 1,
                        }))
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
                      aria-label={`Una unidad más de ${line.name}`}
                      disabled={frozen}
                      onClick={() =>
                        setLine(index, (current) => ({
                          ...current,
                          quantity: current.quantity + 1,
                        }))
                      }
                    >
                      <Plus />
                    </Button>
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <Input
                    ref={index === priced.length - 1 ? priceRef : undefined}
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={`Precio de ${line.name}`}
                    aria-invalid={line.cents === undefined}
                    disabled={frozen}
                    className="ml-auto w-28 text-right"
                    value={line.price}
                    onChange={(event) =>
                      setLine(index, (current) => ({
                        ...current,
                        price: event.target.value,
                      }))
                    }
                  />
                  <span className="mt-1 block text-xs text-muted-foreground">
                    hoy {formatCents(line.todayCents)}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {line.cents === undefined
                    ? "—"
                    : formatCents(line.cents * line.quantity)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Quitar ${line.name}`}
                    disabled={frozen}
                    onClick={() => setLine(index, () => undefined)}
                  >
                    <Trash2 />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {priced.some((line) => line.cents === undefined) && (
        <p className="text-destructive">
          Cada precio tiene que ser mayor a cero y no más que el de hoy.
        </p>
      )}

      {lines.length > 0 && (
        <>
          <p className="text-right text-lg font-semibold tabular-nums">
            Reintegro −{formatCents(totalCents)}
          </p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={restock}
              disabled={frozen}
              onChange={(event) => setRestock(event.target.checked)}
            />
            <span>
              Los productos vuelven al stock
              <span className="block text-xs text-muted-foreground">
                Desmarcalo si volvieron dañados o vencidos.
              </span>
            </span>
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">Se devuelve el dinero en</span>
            <div
              role="radiogroup"
              aria-label="Medio de reintegro"
              className="flex flex-wrap justify-end gap-1"
            >
              {PAYMENT_METHODS.map((option) => (
                <Button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={paymentMethod === option}
                  size="sm"
                  disabled={locked || mutation.isPending}
                  variant={paymentMethod === option ? "default" : "outline"}
                  onClick={() => setPaymentMethod(option)}
                >
                  {paymentMethodLabel(option)}
                </Button>
              ))}
            </div>
          </div>
          {creditNoteLabel ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  size="lg"
                  className="h-auto min-h-11 whitespace-normal"
                  disabled={!canSubmit}
                  onClick={() => submit(true, true)}
                >
                  {mutation.isPending
                    ? "Registrando…"
                    : `Emitir ${creditNoteLabel} e imprimir`}
                </Button>
                <Button
                  size="lg"
                  variant="secondary"
                  className="h-auto min-h-11 whitespace-normal"
                  disabled={!canSubmit}
                  onClick={() => submit(false, true)}
                >
                  Devolución sin factura e imprimir
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                La nota de crédito va a consumidor final y, sin factura que
                citar, ajusta las ventas de los últimos 90 días.
              </p>
            </>
          ) : (
            <Button
              size="lg"
              className="h-auto min-h-11 whitespace-normal"
              disabled={!canSubmit}
              onClick={() => submit(false, true)}
            >
              {mutation.isPending
                ? "Registrando…"
                : "Devolución sin factura e imprimir"}
            </Button>
          )}
          {onExchange && (
            <Button
              size="lg"
              variant="outline"
              className="h-11"
              disabled={!ready || lookups > 0 || frozen}
              onClick={exchange}
            >
              <ArrowLeftRight />
              Cambiar por otros productos
            </Button>
          )}
        </>
      )}

      {mutation.isError && (
        <div className="space-y-1 break-words text-destructive" role="alert">
          <p>{requestErrorMessage(mutation.error)}</p>
          {unconfirmed && (
            <p>
              La devolución pudo haberse registrado igual. Reintentala así
              como está: si ya estaba registrada, no se duplica. Esta ventana
              no se cierra hasta saberlo.
            </p>
          )}
        </div>
      )}

      {result && (
        <ReturnResult
          result={result}
          original={undefined}
          business={business}
          issuer={issuer}
          printOnMount={printRequested}
          onClose={onClose}
        />
      )}

      <ProductSearchPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        catalog={catalog}
        onPick={(entry) => {
          setPaletteOpen(false);
          void addCode(entry.barcode);
        }}
        returnFocusTo={priceRef}
      />
    </div>
  );
}
