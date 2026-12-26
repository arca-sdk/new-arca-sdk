import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { track } from "@arca-sdk/telemetry/posthog";
import { useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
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
  availableInvoiceClasses,
  invoiceClassLabel,
  isFacturaAFamily,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
} from "@arca-sdk/core/invoice";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildSaleTicket,
  businessInfo,
  type BusinessInfo,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import { loadSettings, useSettings } from "#/lib/queries";
import {
  formatCents,
  formatTimestamp,
  localUtcOffsetMinutes,
  MAX_AMOUNT_CENTS,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import { ReceiptStatusBadge } from "@arca-sdk/reports/components/receipt-status";
import { InvoiceResult } from "#/components/invoice-result";
import { ReceiptList } from "#/components/receipt-list";
import { mergeReceipts, resultPrintable } from "#/lib/receipts";
import {
  defaultReceiver,
  receiverAfterInvoice,
  type Receiver,
} from "#/lib/receiver";
import type { InvoiceRow, SaleRow } from "#/lib/types";
import {
  createInvoice,
  createSale,
  type CreateInvoiceInput,
  type CreateInvoiceResult,
  type CreateSaleResult,
  type SettingsView,
} from "#/server/functions";

export const Route = createFileRoute("/_authed/")({
  loader: loadSettings,
  component: Home,
});

function Home() {
  const settingsQuery = useSettings();
  const settings = settingsQuery.data;

  if (!settings) {
    return (
      <QueryPending
        queries={[settingsQuery]}
        message="No se pudo cargar la configuración."
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <InvoiceForm settings={settings} />
      {/* `listInvoices` requires an identity, so wait until the Convex client
          has the Clerk token rather than firing an unauthenticated query. */}
      <Authenticated>
        <InvoiceHistory settings={settings} />
      </Authenticated>
    </div>
  );
}

function InvoiceForm({ settings }: { settings: SettingsView }) {
  const [rawAmount, setRawAmount] = useState("");
  const classes = settings.configured
    ? availableInvoiceClasses(settings.issuerIvaCondition, settings.facturaALeyenda)
    : [];
  // One state for the class and the receiver, so an answered factura can
  // reset them only if all of them still hold what it was sent with (see
  // receiverAfterInvoice).
  const [receiver, setReceiver] = useState(() =>
    settings.configured ? defaultReceiver(classes) : undefined,
  );
  // A settings refresh must keep a failed ticket's retry and operation ID.
  // If the cashier has started typing a ticket, keep Enter on that ticket
  // until they submit or clear it, even if setup finishes elsewhere.
  const classKey = classes.join(",");
  const [previousClassKey, setPreviousClassKey] = useState(classKey);
  if (classKey !== previousClassKey && (receiver || rawAmount === "")) {
    setPreviousClassKey(classKey);
    setReceiver(settings.configured ? defaultReceiver(classes) : undefined);
  }
  function editReceiver(change: Partial<Receiver>) {
    setReceiver((current) => current && { ...current, ...change });
  }
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  const [printable, setPrintable] = useState<PrintableInvoice | undefined>();
  /** Whether the approved invoice should go straight to the printer. */
  const [printRequested, setPrintRequested] = useState(false);
  const [saleResult, setSaleResult] = useState<CreateSaleResult | undefined>();
  /** Whether `saleResult` is a sale saved because its factura was left pending. */
  const [invoicePending, setInvoicePending] = useState(false);
  // Idempotency key of the pending factura. It covers the fiscal fields —
  // class and receiver — as well as the amount, so a retry can never replay
  // a factura recorded for other fiscal data.
  const invoiceOperation = useOperationId([
    rawAmount,
    receiver?.invoiceClass,
    receiver?.receptorCuit,
    receiver?.receptorCondicionIVAId,
    receiver?.receptorDoc,
  ]);
  const saleOperation = useOperationId([rawAmount]);
  const printHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.createAndPrint);
  const saleHotkeyLabel = useHotkeyLabel(INVOICE_HOTKEYS.saleAndPrint);

  // The whole request lives in the variables so a retry after a failure
  // resends exactly what the idempotency key was issued for, even if the
  // operator changed the class or receiver in the meantime.
  const mutation = useMutation({
    mutationFn: ({
      data,
    }: {
      data: CreateInvoiceInput;
      print: boolean;
      /** The class and receiver as the form held them when sent. */
      receiver: Receiver;
    }) => createInvoice({ data }),
    onSuccess: (data, { print, receiver: sent }) => {
      track(`invoice_${data.status}`);
      setPrintRequested(print);
      // The factura went out (or was left pending as a ticket), so the next
      // sale starts from the default class (Factura B for a Responsable
      // Inscripto) with no receiver: a cashier who forgets to switch back
      // after a Factura A issues every sale after it as an A. A rejected
      // one keeps the form, for the operator to fix and resend.
      if (data.status !== "rejected") {
        setReceiver((current) =>
          current && receiverAfterInvoice(current, sent, classes),
        );
      }
      if (data.status === "pending") {
        // ARCA's answer never came (or ARCA could not be reached): the sale
        // was saved as a ticket waiting on its factura, so the customer
        // leaves with that ticket and the next sale is not held up. The
        // factura is retried from Últimos comprobantes.
        invoiceOperation.clear();
        setSaleResult(data.sale);
        setInvoicePending(true);
        return;
      }
      setResult(data);
      if (data.status === "approved") invoiceOperation.clear();
      setPrintable(resultPrintable(data, settings));
    },
  });

  // The non-fiscal path: same amount, no ARCA, straight to the printer. The
  // key travels in the variables for the same reason as the factura's: the
  // Reintentar button must replay the request the key was issued for.
  const saleMutation = useMutation({
    mutationFn: (data: {
      amountCents: number;
      operationId: string;
      utcOffsetMinutes: number;
    }) => createSale({ data }),
    onSuccess: (sale) => {
      track("ticket_created");
      setSaleResult(sale);
      setInvoicePending(false);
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
    !receiver ||
    !isFacturaAFamily(receiver.invoiceClass) ||
    receiver.receptorCuit.replaceAll(/\D/g, "").length === 11;

  const busy = mutation.isPending || saleMutation.isPending;
  // A sale without invoice needs no receiver, only an amount.
  const canSell = amountCents !== undefined && !busy;
  const canInvoice =
    settings.configured && receiver !== undefined && receptorReady && canSell;

  function issueInvoice(print: boolean) {
    if (!canInvoice) return;
    const { invoiceClass, receptorCuit, receptorCondicionIVAId, receptorDoc } =
      receiver;
    setResult(undefined);
    setPrintable(undefined);
    setSaleResult(undefined);
    saleMutation.reset();
    mutation.mutate({
      print,
      receiver,
      data: {
        amountCents,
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
        utcOffsetMinutes: localUtcOffsetMinutes(),
        acceptsPending: true,
      },
    });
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
      utcOffsetMinutes: localUtcOffsetMinutes(),
    });
    setRawAmount("");
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (receiver) issueInvoice(false);
    else sell();
  }

  // Plain Enter runs the primary action. The ticket shortcut works in both modes.
  useHotkey(
    INVOICE_HOTKEYS.createAndPrint,
    () => issueInvoice(true),
    canInvoice,
  );
  useHotkey(INVOICE_HOTKEYS.saleAndPrint, sell, canSell);

  return (
    <Card>
      <CardHeader>
        {settings.configured && receiver ? (
          <>
            <CardTitle>
              Nueva {invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[receiver.invoiceClass])}
            </CardTitle>
            <CardDescription>
              {isFacturaAFamily(receiver.invoiceClass)
                ? "Cliente identificado"
                : "Consumidor final"}
              , punto de venta {String(settings.pointOfSale).padStart(4, "0")}.
              Ingresá el importe y presioná Enter, o {printHotkeyLabel} para crear
              e imprimir. {saleHotkeyLabel} registra la venta sin factura e
              imprime un ticket no fiscal.
            </CardDescription>
          </>
        ) : (
          <>
            <CardTitle>Nuevo ticket</CardTitle>
            <CardDescription>
              Ingresá el importe y presioná Enter para registrar la venta e
              imprimir un ticket no fiscal.{" "}
              {!settings.configured && (
                <>
                  Para emitir facturas,{" "}
                  <Link to="/settings" className="underline underline-offset-4">
                    configurá ARCA
                  </Link>
                  .
                </>
              )}
            </CardDescription>
          </>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          {receiver && (
            <>
              <InvoiceClassSelector
                classes={classes}
                value={receiver.invoiceClass}
                onChange={(value) => editReceiver({ invoiceClass: value })}
                labels={{ ALEY: "Factura A (Operación sujeta a retención)" }}
              />
              <ReceptorFields
                invoiceClass={receiver.invoiceClass}
                receptorCuit={receiver.receptorCuit}
                onReceptorCuitChange={(value) =>
                  editReceiver({ receptorCuit: value })
                }
                receptorCuitInvalid={
                  receiver.receptorCuit !== "" && !receptorReady
                }
                receptorConditions={RECEPTOR_CONDITIONS_A}
                receptorCondicionIVAId={receiver.receptorCondicionIVAId}
                onReceptorCondicionIVAIdChange={(value) =>
                  editReceiver({ receptorCondicionIVAId: value })
                }
                receptorDoc={receiver.receptorDoc}
                onReceptorDocChange={(value) =>
                  editReceiver({ receptorDoc: value })
                }
              />
            </>
          )}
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
              {receiver && (
                <>
                  <Button
                    type="submit"
                    size="lg"
                    className="h-12 flex-1 px-6 sm:flex-none"
                    disabled={!canInvoice}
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
                    disabled={!canInvoice}
                    onClick={() => issueInvoice(true)}
                  >
                    Crear e imprimir
                    <Kbd>{printHotkeyLabel}</Kbd>
                  </Button>
                </>
              )}
              <Button
                type={receiver ? "button" : "submit"}
                variant={receiver ? "secondary" : "default"}
                size="lg"
                className="h-12 flex-1 px-4 sm:flex-none"
                disabled={!canSell}
                onClick={receiver ? sell : undefined}
              >
                {saleMutation.isPending
                  ? `Registrando… ${formatCents(saleMutation.variables.amountCents)}`
                  : "Ticket sin factura"}
                <Kbd>{saleHotkeyLabel}</Kbd>
              </Button>
            </div>
          </div>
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

        {result && settings.configured ? (
          <InvoiceResult
            result={result}
            pointOfSale={settings.pointOfSale}
            printable={printable}
            printOnMount={printRequested}
            business={businessInfo(settings)}
          />
        ) : null}

        {saleResult ? (
          <SaleResult
            sale={saleResult}
            invoicePending={invoicePending}
            business={businessInfo(settings)}
            // A ticket without invoice is printed as it is recorded; one
            // left waiting on its factura, when the factura was to be.
            printOnMount={!invoicePending || printRequested}
          />
        ) : null}
      </CardContent>
    </Card>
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

/**
 * The sale just recorded without invoice: by the user's choice, or because
 * ARCA never answered its factura (`invoicePending`). Either way it has a
 * non-fiscal ticket to print.
 */
function SaleResult({
  sale,
  invoicePending = false,
  business,
  printOnMount = false,
}: {
  sale: CreateSaleResult;
  /** The sale is a factura whose emission ended without ARCA's answer. */
  invoicePending?: boolean;
  business: BusinessInfo;
  printOnMount?: boolean;
}) {
  const printable: PrintableSale = {
    createdAt: sale.createdAt,
    amount: sale.totalCents / 100,
  };
  return (
    <div className="rounded-lg border border-amber-600/30 bg-amber-600/5 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
          {invoicePending
            ? "Venta registrada como ticket"
            : "Venta registrada sin factura"}
        </p>
        {invoicePending ? (
          <ReceiptStatusBadge status="pendingInvoice" />
        ) : null}
      </div>
      {invoicePending ? (
        <p className="mt-2 text-sm">
          ARCA no respondió, así que la venta quedó guardada como ticket y
          podés seguir vendiendo. Cuando ARCA vuelva, buscala en{" "}
          <span className="font-medium">Últimos comprobantes</span> y tocá{" "}
          <span className="font-medium">Reintentar factura</span>: si ARCA
          llegó a autorizarla se recupera esa, no se emite otra.
        </p>
      ) : null}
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

function InvoiceHistory({ settings }: { settings: SettingsView }) {
  const invoices = useQuery(convexQuery(api.invoices.listInvoices, {}));
  const sales = useQuery(convexQuery(api.sales.listSales, {}));
  // Both queries return their own latest 20, so the merged top 20 is exact.
  const receipts = invoices.data && sales.data
    ? mergeReceipts(
        invoices.data as InvoiceRow[],
        sales.data as SaleRow[],
        businessInfo(settings),
        20,
      )
    : undefined;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Últimos comprobantes</CardTitle>
        <CardDescription>
          Los 20 más recientes. Los anteriores, día por día, en{" "}
          <Link to="/history" className="underline underline-offset-4">
            Comprobantes
          </Link>
          .
        </CardDescription>
      </CardHeader>
      <CardContent>
        {receipts ? (
          <ReceiptList
            receipts={receipts}
            settings={settings}
            when="timestamp"
            empty={
              <p className="text-sm text-muted-foreground">
                Todavía no hay comprobantes emitidos.
              </p>
            }
          />
        ) : (
          <QueryPending
            queries={[invoices, sales]}
            message="No se pudieron cargar los comprobantes."
          />
        )}
      </CardContent>
    </Card>
  );
}
