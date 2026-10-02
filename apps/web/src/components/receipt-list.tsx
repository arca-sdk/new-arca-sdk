import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Badge } from "@arca-sdk/ui/components/badge";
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
  formatCents,
  formatTime,
  formatTimestamp,
  formatVoucher,
  formatYyyymmdd,
  localUtcOffsetMinutes,
} from "@arca-sdk/core/format";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  businessInfo,
  type PrintableInvoice,
} from "@arca-sdk/print/lib/receipt";
import { InvoiceResult } from "#/components/invoice-result";
import { asociadoRef, isRefund, type Receipt } from "#/lib/receipts";
import type { InvoiceRow } from "#/lib/types";
import {
  createCreditNote,
  type CreateInvoiceResult,
  type SettingsView,
} from "#/server/functions";

/** Aprobada / Rechazada / Sin factura, as on every list of receipts. */
function StatusBadge({ status }: { status: Receipt["status"] }) {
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

/**
 * The money a receipt moved: what was charged, or with a minus in front
 * what a nota de crédito gave back.
 */
function ReceiptAmount({
  receipt,
  className,
}: {
  receipt: Receipt;
  className?: string;
}) {
  return (
    <span className={className}>
      {isRefund(receipt) && "−"}
      {formatCents(receipt.totalCents)}
    </span>
  );
}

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
 * their actions: the detail, the reprint and the nota de crédito that
 * annuls a factura. `when` picks how the date shows: the whole timestamp
 * on a list that spans days, the time alone on a list of one day.
 */
export function ReceiptList({
  receipts,
  settings,
  when,
}: {
  receipts: Receipt[];
  settings: SettingsView;
  when: "timestamp" | "time";
}) {
  const formatWhen = when === "time" ? formatTime : formatTimestamp;
  const business = businessInfo(settings);
  const [openKey, setOpenKey] = useState<string | undefined>();
  const toggle = (key: string) =>
    setOpenKey((current) => (current === key ? undefined : key));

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
      if (settings.configured && result.status === "approved" && result.cae) {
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
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Mobile: one card per receipt so the actions never hide behind a
          horizontal scroll. */}
      <div className="flex flex-col gap-3 md:hidden">
        {receipts.map((receipt) => (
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
              <StatusBadge status={receipt.status} />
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

      <div className="hidden md:block">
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
            {receipts.map((receipt) => (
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
      </div>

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
          <StatusBadge status={receipt.status} />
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
