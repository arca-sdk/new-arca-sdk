import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { ChevronDown, ChevronUp, FileText, Undo2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import { availableInvoiceClasses } from "@arca-sdk/core/invoice";
import { businessInfo, type BusinessInfo } from "@arca-sdk/print/lib/receipt";
import { formatTime, localDayRange } from "@arca-sdk/core/format";
import { DayPage } from "@arca-sdk/reports/components/day-page";
import { DayTotals } from "@arca-sdk/reports/components/day-totals";
import { sumReceipts } from "@arca-sdk/reports/lib/receipts";
import { validateDaySearch } from "@arca-sdk/reports/lib/search";
import { settingsQueryOptions } from "#/lib/queries";
import { mergeReceipts, type Receipt } from "#/lib/receipts.ts";
import {
  ReceiptAmount,
  ReceiptStatusBadge,
} from "@arca-sdk/reports/components/receipt-status";
import { ReceiptDetail } from "#/components/receipt-detail.tsx";
import { InvoiceSaleDialog } from "#/components/invoice-sale-dialog.tsx";
import { ReturnDialog, type Issuer } from "#/components/return-dialog.tsx";

/**
 * The day shown lives in the URL (`/history?date=2026-09-13`), so a reload
 * or a shared link lands on the same day; no date means today.
 */
export const Route = createFileRoute("/_authed/_admin/history")({
  validateSearch: validateDaySearch,
  component: HistoryPage,
});

/**
 * Mirrors HISTORY_DAY_LIMIT in convex/invoices.ts (the browser can't import
 * it). The queries return one extra row as the "there is more" signal.
 */
const DAY_LIMIT = 1000;

/** The day picker and, under it, that day's receipts. */
function HistoryPage() {
  const { date } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <DayPage
      description="Las facturas, las ventas sin factura y las devoluciones de un día, con sus ítems, para consultar, reimprimir o devolver."
      date={date}
      onChange={(next) => navigate({ search: next === undefined ? {} : { date: next } })}
    >
      {(day) => (
        // Both queries need the Clerk identity on the Convex socket.
        <Authenticated>
          <DayReceipts key={day} day={day} />
        </Authenticated>
      )}
    </DayPage>
  );
}

/** One day's tickets: the totals tiles and the list, both netted of returns. */
function DayReceipts({ day }: { day: string }) {
  const { from, to } = localDayRange(day);
  const { data: settings } = useQuery(settingsQueryOptions);
  const { data: invoiceRows } = useQuery(
    convexQuery(api.invoices.listInvoices, { from, to }),
  );
  const { data: saleRows } = useQuery(
    convexQuery(api.sales.listSales, { from, to }),
  );

  // Settings are waited for too: a ticket printed before they arrive would
  // go out without the business header.
  if (!invoiceRows || !saleRows || !settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const truncated =
    invoiceRows.length > DAY_LIMIT || saleRows.length > DAY_LIMIT;
  const invoices = invoiceRows.slice(0, DAY_LIMIT);
  const sales = saleRows.slice(0, DAY_LIMIT);

  const receipts = mergeReceipts(invoices, sales, businessInfo(settings));
  const issuer: Issuer | undefined = settings.configured
    ? {
        environment: settings.environment,
        cuit: settings.cuit,
        invoiceClasses: availableInvoiceClasses(
          settings.issuerIvaCondition,
          settings.facturaALeyenda,
        ),
      }
    : undefined;

  return (
    <>
      {/* Notas de crédito and devoluciones come out of their side's total;
          the tiles add up what was loaded, so a cut list means cut totals. */}
      <DayTotals sums={sumReceipts(receipts)} partial={truncated} />

      <Card>
        <CardHeader>
          <CardTitle>Tickets del día</CardTitle>
          {truncated && (
            <CardDescription>
              El día tiene más de {DAY_LIMIT} comprobantes; se muestran los
              últimos {DAY_LIMIT} de cada tipo y los totales de arriba solo
              suman esos.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {receipts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hay comprobantes ese día.
            </p>
          ) : (
            <ReceiptList
              receipts={receipts}
              business={businessInfo(settings)}
              issuer={issuer}
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}

/** The day's receipts as cards on narrow screens and as a table on wide ones. */
function ReceiptList({
  receipts,
  business,
  issuer,
}: {
  receipts: Receipt[];
  business: BusinessInfo;
  issuer: Issuer | undefined;
}) {
  const [openKey, setOpenKey] = useState<string | undefined>();
  const toggle = (key: string) =>
    setOpenKey((current) => (current === key ? undefined : key));
  /** The ticket whose return dialog is open. */
  const [returning, setReturning] = useState<Receipt | undefined>();
  /** The ticket without invoice whose factura dialog is open. */
  const [invoicing, setInvoicing] = useState<Receipt | undefined>();

  return (
    <>
      <InvoiceSaleDialog
        receipt={invoicing}
        business={business}
        issuer={issuer}
        onOpenChange={(open) => {
          if (!open) setInvoicing(undefined);
        }}
      />
      <ReturnDialog
        receipt={returning}
        business={business}
        issuer={issuer}
        onOpenChange={(open) => {
          if (!open) setReturning(undefined);
        }}
      />
      {/* Mobile: one card per ticket so the actions never hide behind a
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
                <p className="text-xs text-muted-foreground">
                  {receipt.voucher && (
                    <>
                      <span className="font-mono">{receipt.voucher}</span> ·{" "}
                    </>
                  )}
                  {formatTime(receipt.createdAt)}
                </p>
              </div>
              <ReceiptStatusBadge status={receipt.status} />
            </div>
            <ReceiptAmount
              receipt={receipt}
              className="text-lg font-semibold tabular-nums"
            />
            <ReceiptActions
              receipt={receipt}
              open={openKey === receipt.key}
              onToggle={() => toggle(receipt.key)}
              onReturn={() => setReturning(receipt)}
              onInvoice={() => setInvoicing(receipt)}
            />
            {openKey === receipt.key && <ReceiptDetail receipt={receipt} />}
          </div>
        ))}
      </div>

      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Hora</TableHead>
              <TableHead>Comprobante</TableHead>
              <TableHead className="text-right">Importe</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead className="text-right">Ítems</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {receipts.map((receipt) => {
              const open = openKey === receipt.key;
              return (
                <ReceiptRows
                  key={receipt.key}
                  receipt={receipt}
                  open={open}
                  onToggle={() => toggle(receipt.key)}
                  onReturn={() => setReturning(receipt)}
                  onInvoice={() => setInvoicing(receipt)}
                />
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

/** One receipt as a table row, plus its detail row while expanded. */
function ReceiptRows({
  receipt,
  open,
  onToggle,
  onReturn,
  onInvoice,
}: {
  receipt: Receipt;
  open: boolean;
  onToggle: () => void;
  onReturn: () => void;
  onInvoice: () => void;
}) {
  const units = receipt.items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <>
      <TableRow>
        <TableCell className="tabular-nums">
          {formatTime(receipt.createdAt)}
        </TableCell>
        <TableCell>
          <span className="font-medium">{receipt.title}</span>
          {receipt.voucher && (
            <span className="ml-2 font-mono text-muted-foreground">
              {receipt.voucher}
            </span>
          )}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          <ReceiptAmount receipt={receipt} />
        </TableCell>
        <TableCell>
          <ReceiptStatusBadge status={receipt.status} />
        </TableCell>
        <TableCell className="text-right tabular-nums text-muted-foreground">
          {units}
        </TableCell>
        <TableCell>
          <ReceiptActions
            receipt={receipt}
            open={open}
            onToggle={onToggle}
            onReturn={onReturn}
            onInvoice={onInvoice}
            className="justify-end"
          />
        </TableCell>
      </TableRow>
      {open && (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={6} className="bg-muted/30 p-4">
            <ReceiptDetail receipt={receipt} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** The buttons of one receipt: expand, reprint, the factura of a ticket without one, and the return. */
function ReceiptActions({
  receipt,
  open,
  onToggle,
  onReturn,
  onInvoice,
  className,
}: {
  receipt: Receipt;
  open: boolean;
  onToggle: () => void;
  onReturn: () => void;
  onInvoice: () => void;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap gap-2 ${className ?? ""}`}>
      <Button
        variant="outline"
        size="sm"
        onClick={onToggle}
        aria-expanded={open}
      >
        {open ? <ChevronUp /> : <ChevronDown />}
        {open ? "Ocultar" : "Ver ítems"}
      </Button>
      {receipt.buildTicket && (
        <PrintTicketButton buildTicket={receipt.buildTicket} size="sm" />
      )}
      {receipt.invoiceable && (
        <Button
          variant={receipt.pendingInvoice ? "default" : "outline"}
          size="sm"
          onClick={onInvoice}
          title="Emitir la factura de este ticket"
        >
          <FileText />
          {receipt.pendingInvoice ? "Reintentar factura" : "Facturar"}
        </Button>
      )}
      {receipt.returnable && (
        <Button
          variant="outline"
          size="sm"
          onClick={onReturn}
          title="Devolver productos de este ticket"
        >
          <Undo2 />
          Devolver
        </Button>
      )}
    </div>
  );
}
