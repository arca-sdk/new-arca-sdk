import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { ArrowLeftRight, Minus, Plus, Undo2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Kbd } from "@arca-sdk/ui/components/kbd";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import { cn } from "@arca-sdk/ui/lib/utils";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildFacturaTicket,
  buildSaleTicket,
  type BusinessInfo,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  invoiceClassLabel,
  type InvoiceClass,
  PAYMENT_METHODS,
  paymentMethodLabel,
  refundCents,
  type PaymentMethod,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatVoucher,
  formatYyyymmdd,
  localUtcOffsetMinutes,
} from "@arca-sdk/core/format";
import { productSalesKey } from "@arca-sdk/core/analytics";
import {
  FISCAL_DEADLINE_MS,
  SALE_DEADLINE_MS,
  isConnectionError,
  requestErrorMessage,
  useServerRequest,
} from "#/lib/connection.ts";
import { linesWithCode, type Receipt } from "#/lib/receipts.ts";
import {
  markScannedUnit,
  returnableArgs,
  type Exchange,
} from "#/lib/returns.ts";
import { useScanner } from "#/lib/use-scanner.ts";
import {
  createReturn,
  type CreateReturnResult,
  type ReturnRef,
} from "#/server/functions";

/** The issuer as configured, for the printed nota de crédito's header and QR. */
export interface Issuer {
  environment: "production" | "homologacion";
  cuit: number;
  /** The factura classes the issuer may emit (see availableInvoiceClasses). */
  invoiceClasses: InvoiceClass[];
}

/**
 * The return of some (or all) of what one ticket sold, opened from a row of
 * the latest tickets (F4) or of the history page. The cashier scans each
 * unit the customer brings back, or picks how many of each line come back,
 * whether they go back on the shelf and how the money goes back; the
 * dialog prices the refund the same way the server will (each line's
 * charged total shared out per unit) and shows it before anything is sent.
 *
 * An invoiced ticket gets a nota de crédito through ARCA, printed with the
 * CAE and the reference to the factura; a ticket without invoice gets a
 * non-fiscal devolución. Either way the units are given back line by line,
 * so a second visit can return what the first left and never more.
 *
 * With `onExchange`, the units may instead go toward new items: the
 * register takes them (see Exchange), the cashier scans what the customer
 * takes, and one charge records the return and the new sale, so only the
 * difference changes hands.
 */
export function ReturnDialog({
  receipt,
  business,
  issuer,
  onOpenChange,
  onExchange,
  markProduct,
  markCode,
}: {
  /** The ticket being given back; undefined keeps the dialog closed. */
  receipt: Receipt | undefined;
  business: BusinessInfo;
  /** Undefined while ARCA is not configured: no nota de crédito can be emitted. */
  issuer: Issuer | undefined;
  onOpenChange: (open: boolean) => void;
  /** Hands the chosen units to the register as an exchange; undefined offers no exchange. */
  onExchange?: (exchange: Exchange) => void;
  /**
   * A product (its productSalesKey) one unit of which starts marked: the
   * one the cashier scanned to find the ticket.
   */
  markProduct?: string;
  /**
   * The code that named that product in the search, when one did: the
   * unit marked is the one that code names here (the package of a scale
   * label, not another of the article).
   */
  markCode?: string;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={receipt !== undefined} onOpenChange={onOpenChange}>
      {/* Opens on itself rather than on its first control (the X while
          the ticket loads, then the first line's "+"): a scanner's Enter
          there would close the dialog or add a unit to the return. */}
      <DialogContent
        ref={popupRef}
        initialFocus={popupRef}
        className="top-[10%] max-h-[80dvh] -translate-y-0 gap-3 overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Undo2 className="size-4" />
            Devolución
          </DialogTitle>
          <DialogDescription>
            {receipt && (
              <>
                {receipt.title}
                {receipt.voucher && (
                  <span className="ml-1 font-mono">{receipt.voucher}</span>
                )}{" "}
                · {formatCents(receipt.totalCents)}.{" "}
              </>
            )}
            Escaneá lo que trae el cliente o elegí cuántas unidades vuelven de
            cada línea.
          </DialogDescription>
        </DialogHeader>
        {receipt && (
          // Keyed by ticket so a second return starts from a clean form.
          <ReturnForm
            key={receipt.key}
            receipt={receipt}
            business={business}
            issuer={issuer}
            onClose={() => onOpenChange(false)}
            onExchange={onExchange}
            markProduct={markProduct}
            markCode={markCode}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Which ticket the server is asked to give back: the row's table and id. */
function returnRef(receipt: Receipt): ReturnRef {
  return receipt.kind === "invoice"
    ? { kind: "invoice", id: receipt.key }
    : { kind: "sale", id: receipt.key };
}

/** What the last scan did, said under the lines. */
interface ScanNote {
  message: string;
  error: boolean;
  /** The line it marked, flashed. */
  line?: number;
  /** Grows per scan, so a second scan of the same line flashes it again. */
  seq: number;
}

/**
 * The dialog's body for one ticket: its lines with steppers, the restock
 * and refund-method choices, the running refund, and once sent, the result.
 */
function ReturnForm({
  receipt,
  business,
  issuer,
  onClose,
  onExchange,
  markProduct,
  markCode,
}: {
  receipt: Receipt;
  business: BusinessInfo;
  issuer: Issuer | undefined;
  onClose: () => void;
  onExchange?: (exchange: Exchange) => void;
  markProduct?: string;
  markCode?: string;
}) {
  const ref = returnRef(receipt);
  // The authoritative state of the ticket: which units its earlier returns
  // already gave back. The row in the list only knows the ticket as sold.
  const { data: ticket, isError } = useQuery(
    convexQuery(api.returns.getReturnable, returnableArgs(ref)),
  );
  // A scanned scale label is matched to its article through the layouts.
  const { data: templates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  /** Units to give back, by line index; absent → 0. */
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [restock, setRestock] = useState(true);
  /** How the money goes back; starts as how the ticket was paid. */
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | undefined>();
  const [result, setResult] = useState<CreateReturnResult | undefined>();
  const [printRequested, setPrintRequested] = useState(false);
  const [scanNote, setScanNote] = useState<ScanNote | undefined>();

  const lines = (ticket?.items ?? []).map((item, index) => {
    const remaining = item.quantity - item.returnedQuantity;
    const quantity = Math.min(quantities[index] ?? 0, remaining);
    return {
      index,
      item,
      remaining,
      quantity,
      refundCents:
        quantity > 0 ? refundCents(item, item.returnedQuantity, quantity) : 0,
    };
  });
  const chosen = lines.filter((line) => line.quantity > 0);
  const totalCents = chosen.reduce((sum, line) => sum + line.refundCents, 0);
  const nothingLeft = lines.length > 0 && lines.every((line) => line.remaining <= 0);
  const method = paymentMethod ?? ticket?.paymentMethod ?? "cash";

  // One key per return as it will be sent: the same on a retry after a lost
  // response, a fresh one when the lines or the restock choice change. The
  // refund method is not fiscal, so changing it keeps the key.
  const operation = useOperationId([receipt.key, quantities, restock]);

  // Bounded like the register's own billing: the request fails once the
  // link is known to be down instead of leaving the dialog waiting on it.
  const { offline, send } = useServerRequest();

  const mutation = useMutation({
    mutationFn: ({
      operationId,
    }: {
      operationId: string;
      print: boolean;
    }) =>
      send(
        () =>
          createReturn({
            data: {
              ref,
              lines: chosen.map((line) => ({
                line: line.index,
                quantity: line.quantity,
              })),
              restock,
              paymentMethod: method,
              operationId,
              utcOffsetMinutes: localUtcOffsetMinutes(),
            },
          }),
        // Only the return of a factura goes through ARCA (its nota de
        // crédito); the return of a ticket is answered by the server alone.
        receipt.kind === "invoice" ? FISCAL_DEADLINE_MS : SALE_DEADLINE_MS,
      ),
    onSuccess: (recorded, { print }) => {
      setResult(recorded);
      setPrintRequested(print);
      // A rejected nota de crédito recorded nothing: the same request may
      // be sent again once the cause is fixed, under a new key.
      if (!recorded.creditNote || recorded.creditNote.status === "approved") {
        setQuantities({});
      }
      operation.clear();
    },
  });

  // A rejected nota de crédito recorded nothing, so the same form may be
  // sent again (under a new key) without reopening the dialog.
  const locked =
    result !== undefined && result.creditNote?.status !== "rejected";
  // A request that failed on the link may have been recorded all the same.
  // Sent again as it is, it carries the same key and the server replays it;
  // edited, it would carry a new key and be recorded as a second return,
  // refunded on top of the first. So what makes up the key stays as it was
  // sent until the retry lands, or until the dialog is reopened and shows
  // what the ticket has already given back.
  const unconfirmed = mutation.isError && isConnectionError(mutation.error);
  const frozen = locked || mutation.isPending || unconfirmed;

  // The scanner marks what the customer brings back, one unit per scan,
  // so the cashier does not have to find the line. The dialog takes the
  // scans while it is open (see useScanner), so none reaches the register.
  const scanSeq = useRef(0);
  useScanner((code) => {
    if (!ticket) {
      noteScan(`No se marcó ${code}: el ticket todavía no cargó.`, true);
      return;
    }
    markUnit(linesWithCode(ticket.items, code, templates ?? []), code);
  });

  // A ticket found through one of its products opens with a unit of it
  // marked, as if the cashier had scanned it here: once, when the ticket
  // arrives.
  const markedProduct = useRef(false);
  const markFoundProduct = useEffectEvent((product: string) => {
    if (!ticket) return;
    // By the code first, like a scan here: two packages of one weighed
    // article are two lines, and the label scanned is one of them.
    const byCode = markCode
      ? linesWithCode(ticket.items, markCode, templates ?? [])
      : [];
    markUnit(
      byCode.length > 0
        ? byCode
        : ticket.items.flatMap((item, index) =>
            productSalesKey(item) === product ? [index] : [],
          ),
      product,
    );
  });
  useEffect(() => {
    if (!markProduct || !ticket || markedProduct.current) return;
    markedProduct.current = true;
    markFoundProduct(markProduct);
  }, [markProduct, ticket]);

  function noteScan(message: string, error: boolean, line?: number) {
    setScanNote({ message, error, line, seq: (scanSeq.current += 1) });
  }

  /**
   * One more unit of the product on `matches` (its lines) comes back, from
   * the first line that has one left; `label` names it when none matched.
   */
  function markUnit(matches: number[], label: string) {
    if (!ticket) return;
    if (frozen) {
      noteScan(
        `No se marcó ${label}: la devolución ya se envió. Para otra, cerrá y volvé a abrir.`,
        true,
      );
      return;
    }
    const scanned = markScannedUnit(
      matches,
      lines.map((line) => ({ remaining: line.remaining, marked: line.quantity })),
    );
    const name = (index: number) => ticket.items[index]?.name ?? label;
    switch (scanned.kind) {
      case "marked": {
        const line = lines[scanned.line]!;
        // On top of the latest count: two scans may land before a render.
        setResult(undefined);
        setQuantities((current) => ({
          ...current,
          [scanned.line]: Math.min(line.remaining, (current[scanned.line] ?? 0) + 1),
        }));
        noteScan(
          `Vuelve ${name(scanned.line)} · ${line.quantity + 1} de ${line.remaining}`,
          false,
          scanned.line,
        );
        return;
      }
      case "notOnTicket":
        noteScan(`${label} no está en este ticket.`, true);
        return;
      case "allMarked":
        noteScan(`Ya marcaste todas las unidades de ${name(scanned.line)}.`, true, scanned.line);
        return;
      case "allReturned":
        noteScan(`${name(scanned.line)} ya se devolvió.`, true, scanned.line);
        return;
    }
  }

  /** Sets the units of one line to give back, clamped to what remains. */
  function setQuantity(index: number, remaining: number, next: number) {
    setResult(undefined);
    setQuantities((current) => ({
      ...current,
      [index]: Math.max(0, Math.min(remaining, next)),
    }));
  }

  /** Every line at what it still has to give back. */
  function returnEverything() {
    setResult(undefined);
    setQuantities(
      Object.fromEntries(lines.map((line) => [line.index, line.remaining])),
    );
  }

  /** Sends the return; with `print`, its ticket prints as soon as it lands. */
  function submit(print: boolean) {
    if (chosen.length === 0 || mutation.isPending || offline) return;
    setResult(undefined);
    mutation.mutate({ operationId: operation.acquire(), print });
  }

  /** Hands the chosen units to the register, which records them with the new sale. */
  function exchange() {
    if (!onExchange || chosen.length === 0 || frozen) return;
    onExchange({
      ref,
      original: {
        title: receipt.title,
        voucher: receipt.voucher,
        createdAt: receipt.createdAt,
      },
      lines: chosen.map((line) => ({ line: line.index, quantity: line.quantity })),
      restock,
      returnOperationId: crypto.randomUUID(),
    });
  }

  if (isError) {
    return (
      <p className="text-sm text-destructive">
        No se pudo cargar el ticket. Cerrá y volvé a abrir para reintentar.
      </p>
    );
  }
  if (ticket === undefined) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  if (ticket === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Este comprobante no admite devoluciones.
      </p>
    );
  }

  const fiscal = receipt.kind === "invoice";
  if (fiscal && !issuer) {
    return (
      <p className="text-sm text-muted-foreground">
        Configurá ARCA antes de emitir una nota de crédito.
      </p>
    );
  }
  const submitLabel = fiscal ? "Emitir nota de crédito" : "Registrar devolución";
  const canSubmit =
    chosen.length > 0 && !mutation.isPending && !locked && !offline;

  return (
    <div className="flex flex-col gap-4 text-sm">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Producto</TableHead>
            <TableHead className="text-right">Vendido</TableHead>
            <TableHead className="text-center">Devolver</TableHead>
            <TableHead className="text-right">Reintegro</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map(({ index, item, remaining, quantity, refundCents }) => (
            // Keyed by scan on the line just scanned, so the flash replays.
            <TableRow
              key={scanNote?.line === index ? `${index}#${scanNote.seq}` : index}
              className={cn(
                scanNote?.line === index &&
                  !scanNote.error &&
                  "animate-line-added motion-reduce:animate-none",
              )}
            >
              <TableCell className="font-medium whitespace-normal break-words">
                {item.name}
                {item.custom && (
                  <Badge variant="outline" className="ml-2">
                    Manual
                  </Badge>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground">
                {item.quantity}
                {item.returnedQuantity > 0 && (
                  <span className="block text-xs">
                    ya devueltos {item.returnedQuantity}
                  </span>
                )}
              </TableCell>
              <TableCell>
                {remaining <= 0 ? (
                  <p className="text-center text-xs text-muted-foreground">
                    Devuelto
                  </p>
                ) : (
                  <div className="flex items-center justify-center gap-1">
                    <Button
                      variant="outline"
                      size="icon-xs"
                      aria-label={`Una unidad menos de ${item.name}`}
                      disabled={quantity <= 0 || frozen}
                      onClick={() => setQuantity(index, remaining, quantity - 1)}
                    >
                      <Minus />
                    </Button>
                    <span className="w-8 text-center tabular-nums">
                      {quantity}
                    </span>
                    <Button
                      variant="outline"
                      size="icon-xs"
                      aria-label={`Una unidad más de ${item.name}`}
                      disabled={quantity >= remaining || frozen}
                      onClick={() => setQuantity(index, remaining, quantity + 1)}
                    >
                      <Plus />
                    </Button>
                  </div>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {quantity > 0 ? formatCents(refundCents) : "—"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {scanNote && (
        <p
          role="status"
          aria-live="polite"
          className={scanNote.error ? "text-destructive" : undefined}
        >
          {scanNote.message}
        </p>
      )}

      {nothingLeft ? (
        <p className="text-muted-foreground">
          Este ticket ya se devolvió por completo.
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={frozen}
            onClick={returnEverything}
          >
            Devolver todo
          </Button>
          <p className="text-lg font-semibold tabular-nums">
            Reintegro −{formatCents(totalCents)}
          </p>
        </div>
      )}

      {!nothingLeft && (
        <>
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
                  aria-checked={method === option}
                  size="sm"
                  disabled={locked || mutation.isPending}
                  variant={method === option ? "default" : "outline"}
                  onClick={() => setPaymentMethod(option)}
                >
                  {paymentMethodLabel(option)}
                </Button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              size="lg"
              className="h-11"
              disabled={!canSubmit}
              onClick={() => submit(false)}
            >
              {mutation.isPending
                ? fiscal
                  ? "Emitiendo…"
                  : "Registrando…"
                : submitLabel}
            </Button>
            <Button
              size="lg"
              variant="outline"
              className="h-11"
              disabled={!canSubmit}
              onClick={() => submit(true)}
            >
              {fiscal ? "Emitir e imprimir" : "Registrar e imprimir"}
            </Button>
          </div>
          {onExchange && (
            <div className="flex flex-col gap-1">
              <Button
                size="lg"
                variant="secondary"
                className="h-11"
                disabled={chosen.length === 0 || frozen}
                onClick={exchange}
              >
                <ArrowLeftRight />
                Cambiar por otros productos
              </Button>
              <p className="text-xs text-muted-foreground">
                Vuelve a la caja con lo devuelto a favor del cliente: escaneás
                lo que se lleva y se cobra, o se devuelve, solo la diferencia.
              </p>
            </div>
          )}
        </>
      )}

      {mutation.isError && (
        <div className="space-y-1 break-words text-destructive" role="alert">
          <p>{requestErrorMessage(mutation.error)}</p>
          {unconfirmed && (
            <p>
              La devolución pudo haberse registrado igual. Reintentala así
              como está: si ya estaba registrada, no se duplica. Para
              cambiarla, cerrá esta ventana y volvé a abrirla cuando haya
              conexión: va a mostrar lo que ya se devolvió.
            </p>
          )}
        </div>
      )}

      {result && (
        <ReturnResult
          result={result}
          original={receipt}
          business={business}
          issuer={issuer}
          printOnMount={printRequested}
          onClose={onClose}
        />
      )}
    </div>
  );
}

/**
 * The return just recorded: the refund, the nota de crédito's number and
 * CAE (or ARCA's errors when it was rejected), and the ticket to print.
 * The register shows it too, for the return of an exchange.
 */
export function ReturnResult({
  result,
  original,
  business,
  issuer,
  printOnMount,
  appliedToSale = false,
  onClose,
}: {
  result: CreateReturnResult;
  /**
   * The ticket given back, as listed: the printed return names it.
   * Undefined for goods returned without their sale.
   */
  original: { title: string; voucher?: string; createdAt: number } | undefined;
  business: BusinessInfo;
  issuer: Issuer | undefined;
  printOnMount: boolean;
  /** The refund went toward the new sale of an exchange, not back to the customer. */
  appliedToSale?: boolean;
  /** Undefined shows no close button. */
  onClose?: () => void;
}) {
  const creditNote = result.creditNote;
  const rejected = creditNote?.status === "rejected";
  const items = result.items.map((item) => ({
    description: item.name,
    quantity: item.quantity,
    totalAmount: item.totalCents / 100,
  }));
  let buildTicket: ((width: 58 | 80) => Uint8Array) | undefined;
  if (creditNote) {
    if (creditNote.status === "approved" && creditNote.cae && issuer) {
      const printable: PrintableInvoice = {
        createdAt: creditNote.createdAt,
        environment: issuer.environment,
        cuit: issuer.cuit,
        pointOfSale: creditNote.pointOfSale,
        voucherType: creditNote.voucherType,
        voucherNumber: creditNote.voucherNumber,
        amount: creditNote.totalCents / 100,
        currency: "PES",
        cae: creditNote.cae,
        caeExpiration: creditNote.caeExpiration,
        docTipo: creditNote.receptorDocTipo,
        docNro: creditNote.receptorDocNro,
        receptorCondicionIVAId: creditNote.receptorCondicionIVAId,
        netAmount: creditNote.netCents / 100,
        ivaAmount: creditNote.ivaCents / 100,
        items,
        asociado: original?.voucher
          ? { label: original.title, voucher: original.voucher }
          : undefined,
        periodoAsociado: creditNote.periodo,
      };
      buildTicket = (width) => buildFacturaTicket(printable, business, width);
    }
  } else {
    const printable: PrintableSale = {
      createdAt: result.createdAt,
      amount: result.totalCents / 100,
      items,
      returnOf: { createdAt: original?.createdAt },
    };
    buildTicket = (width) => buildSaleTicket(printable, business, width);
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="flex items-center gap-2 font-medium">
        {rejected ? (
          <>
            Nota de crédito rechazada
            <Badge variant="destructive">Rechazada</Badge>
          </>
        ) : creditNote ? (
          <>
            {invoiceClassLabel(creditNote.voucherType)}{" "}
            <span className="font-mono">
              {formatVoucher(creditNote.pointOfSale, creditNote.voucherNumber)}
            </span>
            <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
              Aprobada
            </Badge>
          </>
        ) : (
          <>
            Devolución registrada
            <Badge className="bg-sky-600/15 text-sky-700 dark:bg-sky-400/15 dark:text-sky-400">
              Sin factura
            </Badge>
          </>
        )}
      </p>
      {!rejected && (
        <p>
          {appliedToSale
            ? `A cuenta del cambio −${formatCents(result.totalCents)}`
            : `Reintegro −${formatCents(result.totalCents)} en ${paymentMethodLabel(result.paymentMethod)}`}
          {result.restocked
            ? " · los productos volvieron al stock"
            : " · sin reponer stock"}
        </p>
      )}
      {creditNote?.cae && (
        <p className="text-muted-foreground">
          CAE <span className="font-mono">{creditNote.cae}</span>
          {creditNote.caeExpiration &&
            ` · vence ${formatYyyymmdd(creditNote.caeExpiration)}`}
        </p>
      )}
      {creditNote && creditNote.errors.length > 0 && (
        <ul className="list-inside list-disc text-destructive">
          {creditNote.errors.map((error) => (
            <li key={error.code}>
              [{error.code}] {error.msg}
            </li>
          ))}
        </ul>
      )}
      {rejected && (
        <p className="text-muted-foreground">
          No se devolvió nada: ni el stock ni el importe cambiaron. Corregí
          la causa y volvé a intentar.
        </p>
      )}
      {creditNote && creditNote.observations.length > 0 && (
        <ul className="list-inside list-disc text-muted-foreground">
          {creditNote.observations.map((obs) => (
            <li key={obs.code}>
              [{obs.code}] {obs.msg}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {buildTicket && (
          <PrintTicketButton
            buildTicket={buildTicket}
            showWidthToggle
            printOnMount={printOnMount}
          />
        )}
        {onClose && (
          <Button variant="outline" onClick={onClose}>
            Cerrar
            <Kbd>Esc</Kbd>
          </Button>
        )}
      </div>
    </div>
  );
}
