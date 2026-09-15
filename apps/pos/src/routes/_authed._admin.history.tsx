import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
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
  DOC_TIPO_OTRO,
  invoiceClassLabel,
  listLineTotalCents,
  receptorDocLabel,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatTime,
  formatVoucher,
  formatYyyymmdd,
} from "@arca-sdk/core/format";
import { settingsQueryOptions } from "#/lib/queries";
import { isIsoDate, localDayRange, shiftIsoDate, toIsoDate } from "#/lib/day";

/**
 * The day shown lives in the URL (`/history?date=2026-09-13`), so a reload
 * or a shared link lands on the same day; no date means today.
 */
export const Route = createFileRoute("/_authed/_admin/history")({
  validateSearch: (search: Record<string, unknown>): { date?: string } =>
    typeof search.date === "string" && isIsoDate(search.date)
      ? { date: search.date }
      : {},
  component: HistoryPage,
});

/**
 * Mirrors HISTORY_DAY_LIMIT in convex/invoices.ts (the browser can't import
 * it). The queries return one extra row as the "there is more" signal.
 */
const DAY_LIMIT = 1000;

/**
 * The register's current local day. Resolved on the client — the server's
 * day may differ from the register's — and refreshed at local midnight and
 * whenever the tab comes back into focus, so a POS left open overnight can
 * still step onto the new day without a reload.
 */
function useToday(): string {
  const [today, setToday] = useState(() => toIsoDate(Date.now()));
  useEffect(() => {
    const refresh = () => setToday(toIsoDate(Date.now()));
    const { to: nextMidnight } = localDayRange(today);
    const timer = setTimeout(
      refresh,
      Math.max(nextMidnight - Date.now(), 0) + 1000,
    );
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [today]);
  return today;
}

type InvoiceRow = Doc<"invoices">;
type SaleRow = Doc<"sales">;
type InvoiceItem = NonNullable<InvoiceRow["items"]>[number];

function HistoryPage() {
  const { date } = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = useToday();
  const day = date ?? today;

  function goTo(next: string) {
    navigate({ search: next === today ? {} : { date: next } });
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Comprobantes</CardTitle>
          <CardDescription>
            Las facturas y las ventas sin factura de un día, con sus ítems,
            para consultar o reimprimir.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label="Día anterior"
              onClick={() => goTo(shiftIsoDate(day, -1))}
            >
              <ChevronLeft />
            </Button>
            <Input
              type="date"
              aria-label="Día"
              className="w-auto"
              value={day}
              max={today}
              onChange={(event) => {
                if (isIsoDate(event.target.value)) goTo(event.target.value);
              }}
            />
            <Button
              variant="outline"
              size="icon"
              aria-label="Día siguiente"
              disabled={day >= today}
              onClick={() => goTo(shiftIsoDate(day, 1))}
            >
              <ChevronRight />
            </Button>
            <Button
              variant="outline"
              disabled={day === today}
              onClick={() => goTo(today)}
            >
              Hoy
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Both queries need the Clerk identity on the Convex socket. */}
      <Authenticated>
        <DayReceipts key={day} day={day} />
      </Authenticated>
    </div>
  );
}

/** One row of the day's list, whether it came from `invoices` or `sales`. */
interface Receipt {
  key: string;
  createdAt: number;
  title: string;
  voucher?: string;
  totalCents: number;
  status: InvoiceRow["status"] | "sale";
  cae?: string;
  caeExpiration?: string;
  receptor?: string;
  globalDiscountPercent?: number;
  items: InvoiceItem[];
  errors: { code: number; msg: string }[];
  /** Undefined when there is nothing to print (a rejected attempt). */
  buildTicket?: (width: 58 | 80) => Uint8Array;
}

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

  // Reprints carry the issuer header as configured now, not a snapshot taken
  // when the ticket was emitted; the fiscal fields (CUIT, point of sale,
  // CAE, amounts, items) do come from the stored row.
  const business: BusinessInfo = settings.configured
    ? {
        name: settings.businessName,
        address: settings.businessAddress,
        grossIncome: settings.grossIncome,
        activityStart: settings.activityStart,
        ivaCondition: settings.issuerIvaCondition,
      }
    : {};

  const receipts: Receipt[] = [
    ...invoices.map((row) => invoiceReceipt(row, business)),
    ...sales.map((row) => saleReceipt(row, business)),
  ].sort((a, b) => b.createdAt - a.createdAt);

  const approved = invoices.filter((row) => row.status === "approved");
  const rejectedCount = invoices.length - approved.length;
  const invoicedCents = approved.reduce(
    (sum, row) => sum + Math.round(row.amount * 100),
    0,
  );
  const salesCents = sales.reduce((sum, row) => sum + row.totalCents, 0);
  // The tiles add up what was loaded, so a cut list means cut totals too.
  const partial = truncated ? " (parcial)" : "";

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Summary
          label={`Facturado${partial}`}
          value={formatCents(invoicedCents)}
          detail={`${approved.length} factura(s)${
            rejectedCount > 0 ? ` · ${rejectedCount} rechazada(s)` : ""
          }`}
        />
        <Summary
          label={`Sin factura${partial}`}
          value={formatCents(salesCents)}
          detail={`${sales.length} venta(s)`}
        />
        <Summary
          label={`Total del día${partial}`}
          value={formatCents(invoicedCents + salesCents)}
          detail={`${approved.length + sales.length} ticket(s)`}
        />
      </div>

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
            <ReceiptList receipts={receipts} />
          )}
        </CardContent>
      </Card>
    </>
  );
}

function Summary({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="px-4 text-xs text-muted-foreground">
        {detail}
      </CardContent>
    </Card>
  );
}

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

function ReceiptList({ receipts }: { receipts: Receipt[] }) {
  const [openKey, setOpenKey] = useState<string | undefined>();
  const toggle = (key: string) =>
    setOpenKey((current) => (current === key ? undefined : key));

  return (
    <>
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
              <StatusBadge status={receipt.status} />
            </div>
            <p className="text-lg font-semibold tabular-nums">
              {formatCents(receipt.totalCents)}
            </p>
            <ReceiptActions
              receipt={receipt}
              open={openKey === receipt.key}
              onToggle={() => toggle(receipt.key)}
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
                />
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

function ReceiptRows({
  receipt,
  open,
  onToggle,
}: {
  receipt: Receipt;
  open: boolean;
  onToggle: () => void;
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
          {formatCents(receipt.totalCents)}
        </TableCell>
        <TableCell>
          <StatusBadge status={receipt.status} />
        </TableCell>
        <TableCell className="text-right tabular-nums text-muted-foreground">
          {units}
        </TableCell>
        <TableCell>
          <ReceiptActions
            receipt={receipt}
            open={open}
            onToggle={onToggle}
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

function ReceiptActions({
  receipt,
  open,
  onToggle,
  className,
}: {
  receipt: Receipt;
  open: boolean;
  onToggle: () => void;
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
    </div>
  );
}

/** The ticket lines and the fiscal data behind one row. */
function ReceiptDetail({ receipt }: { receipt: Receipt }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      {receipt.items.length === 0 ? (
        <p className="text-muted-foreground">
          Este comprobante se registró sin el detalle de ítems.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Producto</TableHead>
              <TableHead>Código</TableHead>
              <TableHead className="text-right">Precio unit.</TableHead>
              <TableHead className="text-right">Cantidad</TableHead>
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {receipt.items.map((item, index) => (
              <TableRow key={index}>
                <TableCell className="font-medium">{item.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {item.custom ? (
                    <Badge variant="outline">Manual</Badge>
                  ) : (
                    item.barcode
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCents(item.unitPriceCents)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {item.quantity}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCents(itemTotalCents(item))}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <div className="flex flex-col gap-1 text-muted-foreground">
        {receipt.globalDiscountPercent !== undefined && (
          <p>Descuento global {receipt.globalDiscountPercent}%</p>
        )}
        {receipt.receptor && <p>Receptor: {receipt.receptor}</p>}
        {receipt.cae && (
          <p>
            CAE <span className="font-mono">{receipt.cae}</span>
            {receipt.caeExpiration &&
              ` · vence ${formatYyyymmdd(receipt.caeExpiration)}`}
          </p>
        )}
        {receipt.errors.length > 0 && (
          <ul className="list-inside list-disc text-destructive">
            {receipt.errors.map((error) => (
              <li key={error.code}>
                [{error.code}] {error.msg}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Rows recorded before discounts existed have no totalCents. */
function itemTotalCents(item: InvoiceItem): number {
  return item.totalCents ?? listLineTotalCents(item);
}

function printableItems(items: InvoiceItem[]) {
  return items.map((item) => ({
    description: item.name,
    quantity: item.quantity,
    totalAmount: itemTotalCents(item) / 100,
  }));
}

function invoiceReceipt(row: InvoiceRow, business: BusinessInfo): Receipt {
  const items = row.items ?? [];
  const printable: PrintableInvoice | undefined =
    row.status === "approved" && row.cae
      ? {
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
          // Rows recorded before receptor support default to sin identificar.
          docTipo: row.receptorDocTipo ?? DOC_TIPO_OTRO,
          docNro: row.receptorDocNro ?? 0,
          receptorCondicionIVAId: row.receptorCondicionIVAId,
          netAmount: row.netAmount,
          ivaAmount: row.ivaAmount,
          items: printableItems(items),
        }
      : undefined;
  return {
    key: row._id,
    createdAt: row.createdAt,
    title: invoiceClassLabel(row.voucherType),
    voucher: formatVoucher(row.pointOfSale, row.voucherNumber),
    totalCents: Math.round(row.amount * 100),
    status: row.status,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    receptor: receptorDocLabel(row.receptorDocTipo, row.receptorDocNro),
    globalDiscountPercent: row.globalDiscountPercent,
    items,
    errors: row.errors ?? [],
    buildTicket: printable
      ? (width) => buildFacturaTicket(printable, business, width)
      : undefined,
  };
}

function saleReceipt(row: SaleRow, business: BusinessInfo): Receipt {
  const printable: PrintableSale = {
    createdAt: row.createdAt,
    amount: row.totalCents / 100,
    items: printableItems(row.items),
  };
  return {
    key: row._id,
    createdAt: row.createdAt,
    title: "Ticket sin factura",
    totalCents: row.totalCents,
    status: "sale",
    globalDiscountPercent: row.globalDiscountPercent,
    items: row.items,
    errors: [],
    buildTicket: (width) => buildSaleTicket(printable, business, width),
  };
}
