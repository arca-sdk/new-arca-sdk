import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  ReceiptStatusBadge,
  type ReceiptStatus,
} from "@arca-sdk/ui/components/receipt-status-badge";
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
  businessInfo,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
} from "@arca-sdk/core/invoice";
import {
  formatArs,
  formatCents,
  formatTime,
  formatTimestamp,
  formatVoucher,
} from "@arca-sdk/core/format";
import { InvoiceResult } from "#/components/invoice-result";
import {
  asociadoRef,
  rowToPrintable,
  type ConfiguredSettings,
} from "#/lib/receipts";
import type { InvoiceListRow, SaleRow } from "#/lib/types";
import { createCreditNote, type CreateInvoiceResult } from "#/server/functions";

/** One list line, whether it came from `invoices` or `sales`. */
interface HistoryEntry {
  key: string;
  createdAt: number;
  title: string;
  voucher?: string;
  amountLabel: string;
  status: ReceiptStatus;
  cae?: string;
  actions: React.ReactNode;
}

/**
 * The comprobantes list shared by the home page (the latest few) and the
 * history page (one whole day): facturas, notas de crédito and sales
 * without invoice merged newest first, each with its reprint and, for a
 * factura nobody annulled yet, the nota de crédito button.
 */
export function ReceiptHistory({
  settings,
  invoices,
  sales,
  limit,
  timeOnly = false,
  title,
  description,
  emptyMessage,
}: {
  settings: ConfiguredSettings;
  invoices: InvoiceListRow[];
  sales: SaleRow[];
  /** Keep only the newest `limit` rows of the merged list. */
  limit?: number;
  /** Show the time of day instead of the full timestamp (lists of one day). */
  timeOnly?: boolean;
  title: string;
  description?: React.ReactNode;
  emptyMessage: string;
}) {
  const business = businessInfo(settings);
  const formatDate = timeOnly ? formatTime : formatTimestamp;

  const [ncResult, setNcResult] = useState<CreateInvoiceResult | undefined>();
  const [ncPrintable, setNcPrintable] = useState<
    PrintableInvoice | undefined
  >();
  const ncMutation = useMutation({
    mutationFn: (original: InvoiceListRow) =>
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

  function onCreditNote(invoice: InvoiceListRow) {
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
    const printable = rowToPrintable(invoice);
    // The server re-checks all of this before emitting; the button only
    // hides what would be refused anyway (an NC, or an already annulled one).
    const canCreditNote =
      invoice.status === "approved" &&
      invoice.voucherType in INVOICE_CLASS_BY_VOUCHER_TYPE &&
      !invoice.annulledById;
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
  const merged = [...invoiceEntries, ...saleEntries].sort(
    (a, b) => b.createdAt - a.createdAt,
  );
  const entries = limit === undefined ? merged : merged.slice(0, limit);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyMessage}</p>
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
                        {formatDate(entry.createdAt)}
                      </p>
                    </div>
                    <ReceiptStatusBadge status={entry.status} />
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
                    <TableHead>{timeOnly ? "Hora" : "Fecha"}</TableHead>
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
                        {formatDate(entry.createdAt)}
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
                        <ReceiptStatusBadge status={entry.status} />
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
