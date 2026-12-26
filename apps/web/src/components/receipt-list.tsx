import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, FileText } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { invoiceClassLabel } from "@arca-sdk/core/invoice";
import {
  formatArs,
  formatTime,
  formatTimestamp,
  formatVoucher,
  formatYyyymmdd,
  localUtcOffsetMinutes,
} from "@arca-sdk/core/format";
import { useReceiptPage } from "@arca-sdk/reports/components/receipt-page";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  asociadoOf,
  businessInfo,
  type PrintableInvoice,
} from "@arca-sdk/print/lib/receipt";
import {
  ReceiptAmount,
  ReceiptStatusBadge,
} from "@arca-sdk/reports/components/receipt-status";
import { InvoiceResult } from "#/components/invoice-result";
import { InvoiceSaleDialog } from "#/components/invoice-sale-dialog";
import { resultPrintable, type Receipt } from "#/lib/receipts";
import type { InvoiceRow } from "#/lib/types";
import {
  createCreditNote,
  type CreateInvoiceResult,
  type SettingsView,
} from "#/server/functions";

/** The voucher number and its link to a nota de crédito, under the title. */
function ReceiptReference({ receipt }: { receipt: Receipt }) {
  return (
    <>
      {receipt.voucher ? (
        <p className="font-mono text-xs text-muted-foreground">
          {receipt.voucher}
        </p>
      ) : null}
      {receipt.annuls ? (
        <p className="text-xs text-muted-foreground">Anula {receipt.annuls}</p>
      ) : null}
      {receipt.annulledBy ? (
        <p className="text-xs text-muted-foreground">
          Anulada por {receipt.annulledBy}
        </p>
      ) : null}
    </>
  );
}

/** Whether the receipt has fiscal data to show besides its row. */
function hasDetail(receipt: Receipt): boolean {
  return (
    receipt.receptor !== undefined ||
    receipt.cae !== undefined ||
    receipt.errors.length > 0 ||
    receipt.observations.length > 0
  );
}

/** The fiscal data behind one stored receipt: receiver, CAE and ARCA's messages. */
function ReceiptDetail({ receipt }: { receipt: Receipt }) {
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      {receipt.receptor ? <p>Receptor: {receipt.receptor}</p> : null}
      {receipt.cae ? (
        <p>
          CAE <span className="font-mono">{receipt.cae}</span>
          {receipt.caeExpiration
            ? ` · vence ${formatYyyymmdd(receipt.caeExpiration)}`
            : null}
        </p>
      ) : null}
      {receipt.errors.length > 0 ? (
        <ul className="list-inside list-disc text-destructive">
          {receipt.errors.map((error) => (
            <li key={error.code}>
              Error {error.code}: {error.msg}
            </li>
          ))}
        </ul>
      ) : null}
      {receipt.observations.length > 0 ? (
        <ul className="list-inside list-disc">
          {receipt.observations.map((observation) => (
            <li key={observation.code}>
              Observación {observation.code}: {observation.msg}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Receipts as cards on narrow screens and as a table on wide ones, with
 * their actions: the detail, the reprint, the nota de crédito that annuls
 * a factura and the factura of a ticket without one (or its retry, when
 * ARCA never answered). `when` picks how the date shows: the whole
 * timestamp on a list that spans days, the time alone on a list of one day.
 *
 * An empty list shows `empty` in place of the rows, and stays mounted:
 * invoicing a day's only ticket takes it off that day's list, and the
 * dialog with ARCA's answer must not go with it.
 */
export function ReceiptList({
  receipts,
  settings,
  when,
  empty,
}: {
  receipts: Receipt[];
  settings: SettingsView;
  when: "timestamp" | "time";
  empty: React.ReactNode;
}) {
  const formatWhen = when === "time" ? formatTime : formatTimestamp;
  const business = businessInfo(settings);
  const { visible, table, more } = useReceiptPage(receipts);
  const [openKey, setOpenKey] = useState<string | undefined>();
  const toggle = (key: string) =>
    setOpenKey((current) => (current === key ? undefined : key));
  const [invoicing, setInvoicing] = useState<Receipt | undefined>();
  // The ticket as the list has it now: a failed attempt can leave it
  // waiting on the factura that was asked for, which the dialog must then
  // repeat. Once invoiced it leaves the list, and the dialog keeps the
  // ticket it opened with.
  const invoicingNow =
    invoicing && (receipts.find((receipt) => receipt.key === invoicing.key) ?? invoicing);

  const [ncResult, setNcResult] = useState<CreateInvoiceResult | undefined>();
  const [ncPrintable, setNcPrintable] = useState<
    PrintableInvoice | undefined
  >();
  const ncMutation = useMutation({
    mutationFn: (original: InvoiceRow) =>
      createCreditNote({
        data: {
          invoiceId: original._id,
          utcOffsetMinutes: localUtcOffsetMinutes(),
        },
      }),
    onSuccess: (result, original) => {
      setNcResult(result);
      setNcPrintable(
        resultPrintable(result, settings, { asociado: asociadoOf(original) }),
      );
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

  function actions(receipt: Receipt) {
    const open = openKey === receipt.key;
    const annullable = settings.configured ? receipt.annullable : undefined;
    return (
      <>
        {hasDetail(receipt) ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => toggle(receipt.key)}
            aria-expanded={open}
          >
            {open ? <ChevronUp /> : <ChevronDown />}
            {open ? "Ocultar" : "Ver detalle"}
          </Button>
        ) : null}
        {receipt.buildTicket ? (
          <PrintTicketButton buildTicket={receipt.buildTicket} size="sm" />
        ) : null}
        {annullable ? (
          <Button
            variant="outline"
            size="sm"
            disabled={ncMutation.isPending}
            onClick={() => onCreditNote(annullable)}
          >
            Crear nota de crédito
          </Button>
        ) : null}
        {settings.configured && receipt.invoiceable ? (
          <Button
            variant={receipt.pendingInvoice ? "default" : "outline"}
            size="sm"
            onClick={() => setInvoicing(receipt)}
            title="Emitir la factura de este ticket"
          >
            <FileText />
            {receipt.pendingInvoice ? "Reintentar factura" : "Facturar"}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {receipts.length === 0 ? empty : !table ? (
        <div className="flex flex-col gap-3">
          {visible.map((receipt) => (
            <div
              key={receipt.key}
              className="flex flex-col gap-2 rounded-lg border p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{receipt.title}</p>
                  <ReceiptReference receipt={receipt} />
                  <p className="text-xs text-muted-foreground">
                    {formatWhen(receipt.createdAt)}
                  </p>
                </div>
                <ReceiptStatusBadge status={receipt.status} />
              </div>
              <ReceiptAmount
                receipt={receipt}
                className="font-mono text-lg font-semibold"
              />
              <div className="mt-1 flex flex-wrap gap-2 empty:hidden">
                {actions(receipt)}
              </div>
              {openKey === receipt.key ? <ReceiptDetail receipt={receipt} /> : null}
            </div>
          ))}
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{when === "time" ? "Hora" : "Fecha"}</TableHead>
              <TableHead>Comprobante</TableHead>
              <TableHead className="text-right">Importe</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead className="hidden lg:table-cell">CAE</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((receipt) => (
              <ReceiptRows
                key={receipt.key}
                receipt={receipt}
                when={formatWhen(receipt.createdAt)}
                open={openKey === receipt.key}
                actions={actions(receipt)}
              />
            ))}
          </TableBody>
        </Table>
      )}
      {more}

      {ncMutation.isError ? (
        <p className="text-sm text-destructive">
          Error: {(ncMutation.error as Error).message}
        </p>
      ) : null}

      {ncResult && settings.configured ? (
        <InvoiceResult
          result={ncResult}
          pointOfSale={settings.pointOfSale}
          printable={ncPrintable}
          business={business}
        />
      ) : null}

      <InvoiceSaleDialog
        receipt={invoicingNow}
        settings={settings}
        business={business}
        onOpenChange={(open) => {
          if (!open) setInvoicing(undefined);
        }}
      />
    </div>
  );
}

/** One receipt as a table row, plus its detail row while expanded. */
function ReceiptRows({
  receipt,
  when,
  open,
  actions,
}: {
  receipt: Receipt;
  when: string;
  open: boolean;
  actions: React.ReactNode;
}) {
  return (
    <>
      <TableRow>
        <TableCell className="whitespace-nowrap tabular-nums">{when}</TableCell>
        <TableCell>
          <p className="font-medium">{receipt.title}</p>
          <ReceiptReference receipt={receipt} />
        </TableCell>
        <TableCell className="text-right font-mono">
          <ReceiptAmount receipt={receipt} />
        </TableCell>
        <TableCell>
          <ReceiptStatusBadge status={receipt.status} />
        </TableCell>
        <TableCell className="hidden font-mono lg:table-cell">
          {receipt.cae ?? "—"}
        </TableCell>
        <TableCell>
          <div className="flex flex-wrap justify-end gap-2">{actions}</div>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={6} className="bg-muted/30 p-4">
            <ReceiptDetail receipt={receipt} />
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
