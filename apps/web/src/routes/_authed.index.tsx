import { useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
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
import { Label } from "@arca-sdk/ui/components/label";
import { ReceptorFields } from "@arca-sdk/ui/components/receptor-fields";
import {
  INVOICE_HOTKEYS,
  useHotkey,
  useHotkeyLabel,
} from "@arca-sdk/ui/lib/hotkeys";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import {
  availableInvoiceClasses,
  classAAuthorizationHint,
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  isFacturaAFamily,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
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
  settingsQueryOptions,
  terminalSettingsQueryOptions,
} from "#/lib/queries";
import {
  formatArs,
  formatCents,
  formatTimestamp,
  formatVoucher,
  formatYyyymmdd,
  MAX_AMOUNT_CENTS,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import type { InvoiceRow, SaleRow } from "#/lib/types";
import {
  createCreditNote,
  createInvoice,
  createSale,
  type CreateInvoiceInput,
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

/** The thermal ticket of an approved factura, from the emission result. */
function printableFrom(
  result: CreateInvoiceResult,
  settings: ConfiguredSettings,
): PrintableInvoice | undefined {
  if (result.status !== "approved" || !result.cae) return undefined;
  return {
    createdAt: Date.now(),
    environment: settings.environment,
    cuit: settings.cuit,
    pointOfSale: settings.pointOfSale,
    voucherType: result.voucherType,
    voucherNumber: result.voucherNumber,
    amount: result.totalCents / 100,
    currency: "PES",
    cae: result.cae,
    caeExpiration: result.caeExpiration,
    // Receiver identification exactly as it was sent to WSFE.
    docTipo: result.docTipo,
    docNro: result.docNro,
    receptorCondicionIVAId: result.condicionIVAId,
    netAmount: result.netAmount,
    ivaAmount: result.ivaAmount,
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
            Antes de emitir facturas hay que cargar el CUIT, el punto de venta,
            el certificado y la clave privada.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button render={<Link to="/settings" />}>Ir a Configuración</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {/* Keyed by issuer condition + leyenda flag so the class state resets
          to the new default when the settings change (e.g. A → ALEY). */}
      <InvoiceForm
        key={`${settings.issuerIvaCondition}:${settings.facturaALeyenda}`}
        settings={settings}
      />
      {/* `listInvoices` requires an identity, so wait until the Convex client
          has the Clerk token rather than firing an unauthenticated query. */}
      <Authenticated>
        <InvoiceHistory settings={settings} />
      </Authenticated>
    </div>
  );
}

function InvoiceForm({ settings }: { settings: ConfiguredSettings }) {
  const pointOfSale = settings.pointOfSale;
  const classes = availableInvoiceClasses(
    settings.issuerIvaCondition,
    settings.facturaALeyenda,
  );
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass>(classes[0]!);
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  const [rawAmount, setRawAmount] = useState("");
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  const [printable, setPrintable] = useState<PrintableInvoice | undefined>();
  /** Whether the approved invoice should go straight to the printer. */
  const [printRequested, setPrintRequested] = useState(false);
  const [saleResult, setSaleResult] = useState<CreateSaleResult | undefined>();
  const { data: terminal } = useQuery(terminalSettingsQueryOptions);
  /** A Point terminal is linked, so the amount can be charged on it. */
  const pointReady =
    terminal?.configured === true && terminal.terminalId !== undefined;
  /**
   * The charge currently on the terminal. `fromList` marks one reopened from
   * the unfinished list, unrelated to the amount typed now.
   */
  const [activePayment, setActivePayment] = useState<
    { reference: string; print: boolean; fromList: boolean } | undefined
  >();
  // Idempotency key of the pending factura. It covers the fiscal fields —
  // class and receiver — as well as the amount, so a retry can never replay
  // a factura recorded for other fiscal data.
  const invoiceOperation = useOperationId([
    rawAmount,
    invoiceClass,
    receptorCuit,
    receptorCondicionIVAId,
    receptorDoc,
  ]);
  const saleOperation = useOperationId([rawAmount]);
  const printHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.createAndPrint);
  const saleHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.saleAndPrint);

  // The whole request lives in the variables so a retry after a failure
  // resends exactly what the idempotency key was issued for, even if the
  // operator changed the class or receiver in the meantime.
  const mutation = useMutation({
    mutationFn: ({ data }: { data: CreateInvoiceInput; print: boolean }) =>
      createInvoice({ data }),
    onSuccess: (data, { print }) => {
      setResult(data);
      if (data.status === "approved") invoiceOperation.clear();
      setPrintRequested(print);
      setPrintable(printableFrom(data, settings));
    },
  });

  // The terminal path: the same request goes to the server, which sends the
  // amount to the Point and freezes the request; the factura follows once
  // the charge is approved (ActiveTerminalPayment).
  const pointMutation = useMutation({
    mutationFn: ({ data }: { data: CreateInvoiceInput; print: boolean }) =>
      startTerminalPayment({ data }),
    onSuccess: (payment, { print }) => {
      setActivePayment({ reference: payment.reference, print, fromList: false });
    },
  });

  // The non-fiscal path: same amount, no ARCA, straight to the printer. The
  // key travels in the variables for the same reason as the factura's: the
  // Reintentar button must replay the request the key was issued for.
  const saleMutation = useMutation({
    mutationFn: (data: { amountCents: number; operationId: string }) =>
      createSale({ data }),
    onSuccess: (sale) => {
      setSaleResult(sale);
      saleOperation.clear();
    },
  });

  const parsedCents = parsePriceToCents(rawAmount);
  // Mirror the server's bound so the form never offers a submit it will refuse.
  const amountCents =
    parsedCents !== undefined && parsedCents <= MAX_AMOUNT_CENTS
      ? parsedCents
      : undefined;
  // The A family cannot be issued without an 11-digit receiver CUIT.
  const receptorReady =
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;

  const busy =
    mutation.isPending ||
    saleMutation.isPending ||
    pointMutation.isPending ||
    activePayment !== undefined;
  const canSubmit = amountCents !== undefined && receptorReady && !busy;
  // A sale without invoice needs no receiver, only an amount.
  const canSell = amountCents !== undefined && !busy;
  const canCharge = canSubmit && pointReady;

  /** The request as the server functions expect it, under the amount's key. */
  function buildInput(amount: number): CreateInvoiceInput {
    return {
      amountCents: amount,
      operationId: invoiceOperation.acquire(),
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
    };
  }

  function chargeWithPoint(print: boolean) {
    if (!canCharge) return;
    setResult(undefined);
    setPrintable(undefined);
    setSaleResult(undefined);
    mutation.reset();
    saleMutation.reset();
    // The factura keeps this amount's key (so it can never be emitted twice
    // for it); each charge gets its own reference on the server.
    pointMutation.mutate({ print, data: buildInput(amountCents) });
    setRawAmount("");
  }

  /** The factura the terminal charge turned into (approved or rejected). */
  function handleTerminalInvoice(invoice: CreateInvoiceResult) {
    setResult(invoice);
    setPrintRequested(activePayment?.print ?? false);
    setPrintable(printableFrom(invoice, settings));
    if (invoice.status === "approved") {
      if (!activePayment?.fromList) invoiceOperation.clear();
      setActivePayment(undefined);
    }
  }

  function submit(print: boolean) {
    if (!canSubmit) return;
    setResult(undefined);
    setPrintable(undefined);
    setSaleResult(undefined);
    saleMutation.reset();
    mutation.mutate({ print, data: buildInput(amountCents) });
    // Clear the field as the request leaves, not when the CAE arrives: the
    // amount travels in the mutation variables, and the operator is often
    // already typing the next one before ARCA answers. Clearing later would
    // wipe those keystrokes.
    setRawAmount("");
  }

  function sell() {
    if (!canSell) return;
    setResult(undefined);
    setPrintable(undefined);
    setSaleResult(undefined);
    mutation.reset();
    saleMutation.mutate({
      amountCents,
      operationId: saleOperation.acquire(),
    });
    setRawAmount("");
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    submit(false);
  }

  // Plain Enter submits the form; the chord also prints the ticket.
  useHotkey(INVOICE_HOTKEYS.createAndPrint, () => submit(true), canSubmit);
  useHotkey(INVOICE_HOTKEYS.saleAndPrint, sell, canSell);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {invoiceClass
            ? `Nueva ${invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[invoiceClass])}`
            : "Nueva Factura"}
        </CardTitle>
        <CardDescription>
          {isFacturaAFamily(invoiceClass)
            ? "Cliente identificado"
            : "Consumidor final"}
          ,
          punto de venta {String(pointOfSale).padStart(4, "0")}. Ingresá el
          importe y presioná Enter, o {printHotkeyLabel} para crear e
          imprimir. {saleHotkeyLabel} registra la venta sin factura e imprime
          un ticket no fiscal.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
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
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            <div className="flex flex-1 flex-col gap-2 sm:min-w-64">
              <Label htmlFor="amount">Importe (ARS)</Label>
              <Input
                id="amount"
                inputMode="decimal"
                placeholder="0,00"
                autoComplete="off"
                autoFocus
                value={rawAmount}
                onChange={(event) => setRawAmount(event.target.value)}
                aria-invalid={rawAmount !== "" && amountCents === undefined}
                className="h-12 text-2xl font-semibold md:text-2xl"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                size="lg"
                className="h-12 flex-1 px-6 sm:flex-none"
                disabled={!canSubmit}
              >
                {mutation.isPending
                  ? `Solicitando CAE… ${formatCents(
                      mutation.variables.data.amountCents,
                    )}`
                  : "Crear factura"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="h-12 flex-1 px-4 sm:flex-none"
                disabled={!canSubmit}
                onClick={() => submit(true)}
              >
                Crear e imprimir
                <Kbd>{printHotkeyLabel}</Kbd>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="h-12 flex-1 px-4 sm:flex-none"
                disabled={!canSell}
                onClick={sell}
              >
                {saleMutation.isPending
                  ? `Registrando… ${formatCents(saleMutation.variables.amountCents)}`
                  : "Ticket sin factura"}
                <Kbd>{saleHotkeyLabel}</Kbd>
              </Button>
            </div>
          </div>
          {pointReady && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">
                Mercado Pago Point
              </span>
              <Button
                type="button"
                size="lg"
                className="h-12 px-6"
                disabled={!canCharge}
                onClick={() => chargeWithPoint(false)}
              >
                {pointMutation.isPending
                  ? `Enviando a la terminal… ${formatCents(
                      pointMutation.variables.data.amountCents,
                    )}`
                  : "Cobrar con Point"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="h-12 px-4"
                disabled={!canCharge}
                onClick={() => chargeWithPoint(true)}
              >
                Cobrar con Point e imprimir
              </Button>
            </div>
          )}
        </form>

        {/* The field was cleared on submit, so a failed attempt is retried
            from its own variables: same amount, same idempotency key. */}
        {mutation.isError ? (
          <RetryError
            message={(mutation.error as Error).message}
            amountCents={mutation.variables.data.amountCents}
            disabled={busy}
            onRetry={() => mutation.mutate(mutation.variables)}
          />
        ) : null}
        {saleMutation.isError ? (
          <RetryError
            message={(saleMutation.error as Error).message}
            amountCents={saleMutation.variables.amountCents}
            disabled={busy}
            onRetry={() => saleMutation.mutate(saleMutation.variables)}
          />
        ) : null}
        {pointMutation.isError ? (
          <RetryError
            message={(pointMutation.error as Error).message}
            amountCents={pointMutation.variables.data.amountCents}
            disabled={busy}
            onRetry={() => pointMutation.mutate(pointMutation.variables)}
          />
        ) : null}

        {/* The charge rows need the Clerk identity on the Convex socket. */}
        <Authenticated>
          {activePayment ? (
            <ActiveTerminalPayment
              key={activePayment.reference}
              reference={activePayment.reference}
              onInvoice={handleTerminalInvoice}
              onClose={() => setActivePayment(undefined)}
            />
          ) : null}
          {pointReady ? (
            <UnfinishedTerminalPayments
              exclude={activePayment?.reference}
              disabled={busy}
              onResume={(reference) => {
                setResult(undefined);
                setPrintable(undefined);
                setSaleResult(undefined);
                setActivePayment({ reference, print: false, fromList: true });
              }}
            />
          ) : null}
        </Authenticated>

        {result ? (
          <InvoiceResult
            result={result}
            pointOfSale={pointOfSale}
            printable={printable}
            printOnMount={printRequested}
            business={businessInfo(settings)}
          />
        ) : null}

        {saleResult ? (
          <SaleResult
            sale={saleResult}
            business={businessInfo(settings)}
            printOnMount
          />
        ) : null}
      </CardContent>
    </Card>
  );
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

function RetryError({
  message,
  amountCents,
  disabled,
  onRetry,
}: {
  message: string;
  amountCents: number;
  disabled: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-destructive">
        Error al enviar {formatCents(amountCents)}: {message}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={onRetry}
      >
        Reintentar
      </Button>
    </div>
  );
}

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
  };
  return (
    <div className="rounded-lg border border-amber-600/30 bg-amber-600/5 p-4">
      <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
        Venta registrada sin factura
      </p>
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <p className="text-xs text-muted-foreground">Importe</p>
          <p className="font-mono text-lg font-semibold">
            {formatCents(sale.totalCents)}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Fecha</p>
          <p className="font-mono text-lg font-semibold">
            {formatTimestamp(sale.createdAt)}
          </p>
        </div>
      </div>
      <div className="mt-4">
        <PrintTicketButton
          buildTicket={(width) => buildSaleTicket(printable, business, width)}
          showWidthToggle
          printOnMount={printOnMount}
        />
      </div>
    </div>
  );
}

function InvoiceResult({
  result,
  pointOfSale,
  printable,
  printOnMount = false,
  business,
}: {
  result: CreateInvoiceResult;
  pointOfSale: number;
  printable?: PrintableInvoice;
  printOnMount?: boolean;
  business: BusinessInfo;
}) {
  if (result.status === "approved") {
    return (
      <div className="rounded-lg border border-emerald-600/30 bg-emerald-600/5 p-4">
        <p className="text-sm font-medium text-emerald-600 dark:text-emerald-400">
          {invoiceClassLabel(result.voucherType)} aprobada
        </p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Importe</p>
            <p className="font-mono text-lg font-semibold">
              {formatCents(result.totalCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Comprobante</p>
            <p className="font-mono text-lg font-semibold">
              {formatVoucher(pointOfSale, result.voucherNumber)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">CAE</p>
            <p className="font-mono text-lg font-semibold">{result.cae}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Vencimiento CAE</p>
            <p className="font-mono text-lg font-semibold">
              {result.caeExpiration ? formatYyyymmdd(result.caeExpiration) : "—"}
            </p>
          </div>
        </div>
        {result.payment ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Pago: {describePaymentMethod(result.payment)}
            {result.payment.lastFourDigits
              ? ` •••• ${result.payment.lastFourDigits}`
              : ""}
            {result.payment.installments !== undefined &&
            result.payment.installments > 1
              ? ` · ${result.payment.installments} cuotas`
              : ""}
          </p>
        ) : null}
        {result.observations.length > 0 ? (
          <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
            {result.observations.map((obs) => (
              <li key={obs.code}>
                Observación {obs.code}: {obs.msg}
              </li>
            ))}
          </ul>
        ) : null}
        {printable ? (
          <div className="mt-4">
            <PrintTicketButton
              buildTicket={(width) =>
                buildFacturaTicket(printable, business, width)
              }
              showWidthToggle
              printOnMount={printOnMount}
            />
          </div>
        ) : null}
      </div>
    );
  }

  const authorizationHint = classAAuthorizationHint(
    result.invoiceClass,
    result.errors,
  );
  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
      <p className="text-sm font-medium text-destructive">
        {invoiceClassLabel(result.voucherType)} rechazada por ARCA
      </p>
      <ul className="mt-2 space-y-1 text-sm">
        {result.errors.map((err) => (
          <li key={`err-${err.code}`}>
            Error {err.code}: {err.msg}
          </li>
        ))}
        {result.observations.map((obs) => (
          <li key={`obs-${obs.code}`}>
            Observación {obs.code}: {obs.msg}
          </li>
        ))}
        {result.errors.length === 0 && result.observations.length === 0 ? (
          <li>ARCA no devolvió detalles.</li>
        ) : null}
      </ul>
      {authorizationHint ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {authorizationHint}
        </p>
      ) : null}
    </div>
  );
}

/** The "Asociado" ticket line for a nota de crédito. */
function asociadoRef(original: {
  voucherType: number;
  pointOfSale: number;
  voucherNumber: number;
}): { label: string; voucher: string } {
  return {
    label: invoiceClassLabel(original.voucherType),
    voucher: formatVoucher(original.pointOfSale, original.voucherNumber),
  };
}

function rowToPrintable(
  row: InvoiceRow,
  annulled?: InvoiceRow,
): PrintableInvoice | undefined {
  if (row.status !== "approved" || !row.cae) return undefined;
  return {
    createdAt: row.createdAt,
    environment: row.environment,
    cuit: row.cuit,
    pointOfSale: row.pointOfSale,
    voucherType: row.voucherType,
    voucherNumber: row.voucherNumber,
    amount: row.amount,
    currency: row.currency,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    // Rows recorded before receptor support default to sin identificar (99/0).
    docTipo: row.receptorDocTipo ?? 99,
    docNro: row.receptorDocNro ?? 0,
    receptorCondicionIVAId: row.receptorCondicionIVAId,
    netAmount: row.netAmount,
    ivaAmount: row.ivaAmount,
    asociado: annulled ? asociadoRef(annulled) : undefined,
    payment: row.payment
      ? {
          description: describePaymentMethod(row.payment),
          lastFourDigits: row.payment.lastFourDigits,
          installments: row.payment.installments,
          authorizationCode: row.payment.authorizationCode,
        }
      : undefined,
  };
}

function StatusBadge({ status }: { status: InvoiceRow["status"] | "sale" }) {
  if (status === "sale") {
    return (
      <Badge className="bg-amber-600/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400">
        Sin factura
      </Badge>
    );
  }
  return status === "approved" ? (
    <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
      Aprobada
    </Badge>
  ) : (
    <Badge variant="destructive">Rechazada</Badge>
  );
}

/** One history line, whether it came from `invoices` or `sales`. */
interface HistoryEntry {
  key: string;
  createdAt: number;
  title: string;
  voucher?: string;
  amountLabel: string;
  status: InvoiceRow["status"] | "sale";
  cae?: string;
  actions: React.ReactNode;
}

function InvoiceHistory({ settings }: { settings: ConfiguredSettings }) {
  const { data } = useQuery(convexQuery(api.invoices.listInvoices, {}));
  const { data: salesData } = useQuery(convexQuery(api.sales.listSales, {}));
  const invoices = (data ?? []) as InvoiceRow[];
  const sales = (salesData ?? []) as SaleRow[];
  const business = businessInfo(settings);
  const byId = new Map(invoices.map((row) => [row._id, row]));
  // Originals already annulled by an approved NC lose their NC button. The
  // server re-checks against the full table, so the 20-row window is only
  // cosmetic here.
  const annulledIds = new Set(
    invoices
      .filter((row) => row.status === "approved" && row.annulsId)
      .map((row) => row.annulsId),
  );

  const [ncResult, setNcResult] = useState<CreateInvoiceResult | undefined>();
  const [ncPrintable, setNcPrintable] = useState<
    PrintableInvoice | undefined
  >();
  const ncMutation = useMutation({
    mutationFn: (original: InvoiceRow) =>
      createCreditNote({ data: { invoiceId: original._id } }),
    onSuccess: (result, original) => {
      setNcResult(result);
      if (result.status === "approved" && result.cae) {
        setNcPrintable({
          createdAt: Date.now(),
          environment: settings.environment,
          cuit: settings.cuit,
          pointOfSale: settings.pointOfSale,
          voucherType: result.voucherType,
          voucherNumber: result.voucherNumber,
          amount: original.amount,
          currency: "PES",
          cae: result.cae,
          caeExpiration: result.caeExpiration,
          docTipo: result.docTipo,
          docNro: result.docNro,
          receptorCondicionIVAId: result.condicionIVAId,
          netAmount: result.netAmount,
          ivaAmount: result.ivaAmount,
          asociado: asociadoRef(original),
        });
      }
    },
  });

  function onCreditNote(invoice: InvoiceRow) {
    if (ncMutation.isPending) return;
    const ok = window.confirm(
      `¿Emitir una nota de crédito por ${formatArs(invoice.amount)} para anular la ${invoiceClassLabel(invoice.voucherType)} ${formatVoucher(invoice.pointOfSale, invoice.voucherNumber)}?`,
    );
    if (!ok) return;
    setNcResult(undefined);
    setNcPrintable(undefined);
    ncMutation.mutate(invoice);
  }

  const invoiceEntries: HistoryEntry[] = invoices.map((invoice) => {
    const annulled = invoice.annulsId ? byId.get(invoice.annulsId) : undefined;
    const printable = rowToPrintable(invoice, annulled);
    const canCreditNote =
      invoice.status === "approved" &&
      invoice.voucherType in INVOICE_CLASS_BY_VOUCHER_TYPE &&
      !annulledIds.has(invoice._id);
    return {
      key: invoice._id,
      createdAt: invoice.createdAt,
      title: invoiceClassLabel(invoice.voucherType),
      voucher: formatVoucher(invoice.pointOfSale, invoice.voucherNumber),
      amountLabel: formatArs(invoice.amount),
      status: invoice.status,
      cae: invoice.cae,
      actions: (
        <>
          {canCreditNote ? (
            <Button
              variant="outline"
              size="sm"
              disabled={ncMutation.isPending}
              onClick={() => onCreditNote(invoice)}
            >
              Crear nota de crédito
            </Button>
          ) : null}
          {printable ? (
            <PrintTicketButton
              buildTicket={(width) =>
                buildFacturaTicket(printable, business, width)
              }
              size="sm"
            />
          ) : null}
        </>
      ),
    };
  });
  const saleEntries: HistoryEntry[] = sales.map((sale) => {
    const printable: PrintableSale = {
      createdAt: sale.createdAt,
      amount: sale.totalCents / 100,
    };
    return {
      key: sale._id,
      createdAt: sale.createdAt,
      title: "Ticket sin factura",
      amountLabel: formatCents(sale.totalCents),
      status: "sale",
      actions: (
        <PrintTicketButton
          buildTicket={(width) => buildSaleTicket(printable, business, width)}
          size="sm"
        />
      ),
    };
  });
  // Both queries return their own latest 20, so the merged top 20 is exact.
  const entries = [...invoiceEntries, ...saleEntries]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Últimos comprobantes</CardTitle>
        <CardDescription>Los 20 más recientes.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay comprobantes emitidos.
          </p>
        ) : (
          <>
            {/* Mobile: one card per row so the actions never hide behind a
                horizontal scroll. */}
            <div className="flex flex-col gap-3 md:hidden">
              {entries.map((entry) => (
                <div
                  key={entry.key}
                  className="flex flex-col gap-2 rounded-lg border p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{entry.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {entry.voucher ? (
                          <>
                            <span className="font-mono">{entry.voucher}</span>{" "}
                            ·{" "}
                          </>
                        ) : null}
                        {formatTimestamp(entry.createdAt)}
                      </p>
                    </div>
                    <StatusBadge status={entry.status} />
                  </div>
                  <p className="font-mono text-lg font-semibold">
                    {entry.amountLabel}
                  </p>
                  {entry.cae ? (
                    <p className="text-xs text-muted-foreground">
                      CAE: <span className="font-mono">{entry.cae}</span>
                    </p>
                  ) : null}
                  <div className="mt-1 flex flex-wrap gap-2 empty:hidden">
                    {entry.actions}
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Comprobante</TableHead>
                    <TableHead className="text-right">Importe</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead className="hidden lg:table-cell">CAE</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => (
                    <TableRow key={entry.key}>
                      <TableCell className="whitespace-nowrap">
                        {formatTimestamp(entry.createdAt)}
                      </TableCell>
                      <TableCell>
                        <p className="font-medium">{entry.title}</p>
                        {entry.voucher ? (
                          <p className="font-mono text-xs text-muted-foreground">
                            {entry.voucher}
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {entry.amountLabel}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={entry.status} />
                      </TableCell>
                      <TableCell className="hidden font-mono lg:table-cell">
                        {entry.cae ?? "—"}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-end gap-2">
                          {entry.actions}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}

        {ncMutation.isError ? (
          <p className="text-sm text-destructive">
            Error: {(ncMutation.error as Error).message}
          </p>
        ) : null}

        {ncResult ? (
          <InvoiceResult
            result={ncResult}
            pointOfSale={settings.pointOfSale}
            printable={ncPrintable}
            business={business}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
