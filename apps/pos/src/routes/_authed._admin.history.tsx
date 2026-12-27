import { useLayoutEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { ChevronDown, ChevronUp, FileText, Undo2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Button } from "@arca-sdk/ui/components/button";
import { Input } from "@arca-sdk/ui/components/input";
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
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { useReceiptPage } from "@arca-sdk/reports/components/receipt-page";
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import { businessInfo, type BusinessInfo } from "@arca-sdk/print/lib/receipt";
import { formatTime, localDayRange } from "@arca-sdk/core/format";
import { DayPage } from "@arca-sdk/reports/components/day-page";
import { DayTotals } from "@arca-sdk/reports/components/day-totals";
import { sumReceipts } from "@arca-sdk/reports/lib/receipts";
import {
  validateDaySearch,
  validateProductSearch,
} from "@arca-sdk/reports/lib/search";
import { useSettings } from "#/lib/queries";
import {
  issuerFromSettings,
  mergeReceipts,
  receiptsWithProduct,
  type Issuer,
  type Receipt,
} from "#/lib/receipts.ts";
import {
  ReceiptAmount,
  ReceiptStatusBadge,
} from "@arca-sdk/reports/components/receipt-status";
import { ReceiptDetail } from "#/components/receipt-detail.tsx";
import { InvoiceSaleDialog } from "#/components/invoice-sale-dialog.tsx";
import { ReturnDialog } from "#/components/return-dialog.tsx";
import { saveExchange, useExchange } from "#/lib/returns.ts";

/**
 * The day shown lives in the URL (`/history?date=2026-09-13`), so a reload
 * or a shared link lands on the same day; no date means today. So does the
 * product the day's tickets are filtered by (`&product=coca`), which the
 * Informes lookup links to.
 */
export const Route = createFileRoute("/_authed/_admin/history")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...validateDaySearch(search),
    ...validateProductSearch(search),
  }),
  component: HistoryPage,
});

/**
 * Mirrors HISTORY_DAY_LIMIT in convex/invoices.ts (the browser can't import
 * it). The queries return one extra row as the "there is more" signal.
 */
const DAY_LIMIT = 1000;

/** Pause after the last keystroke in the product filter before the URL takes it. */
const FILTER_DELAY_MS = 300;

/**
 * The day picker and, under it, that day's receipts. The product filter
 * stays on while the day changes, to follow a product from day to day.
 */
function HistoryPage() {
  const { date, product } = Route.useSearch();
  const navigate = Route.useNavigate();
  const filter = useProductFilter(product, (next) =>
    navigate({ search: (prev) => ({ ...prev, product: next }), replace: true }),
  );
  return (
    <DayPage
      description="Las facturas, las ventas sin factura y las devoluciones de un día, con sus ítems, para consultar, reimprimir o devolver."
      date={date}
      onChange={(next) => navigate({ search: (prev) => ({ ...prev, date: next }) })}
    >
      {(day) => (
        // Both queries need the Clerk identity on the Convex socket.
        <Authenticated>
          <DayReceipts key={day} day={day} filter={filter} />
        </Authenticated>
      )}
    </DayPage>
  );
}

/** The product filter: the field's text, and the filter in force. */
interface ProductFilter {
  text: string;
  onTextChange: (text: string) => void;
  /** What the list is filtered by, as in the URL; undefined → no filter. */
  product: string | undefined;
}

/**
 * The product filter's field, kept in the URL a pause after the last
 * keystroke; the list follows the URL. The field holds its own text, so
 * typing never waits on the router, and takes the URL's when it changes
 * from outside: the Informes link, the menu's Comprobantes, back.
 */
function useProductFilter(
  product: string | undefined,
  write: (product: string | undefined) => void,
): ProductFilter {
  const [text, setText] = useState(product ?? "");
  /** The URL's product as last seen, to notice when it changes. */
  const [seen, setSeen] = useState(product);
  /** The product this field last put in the URL. */
  const [written, setWritten] = useState(product);
  /** Bumped by every change from outside, to drop the write typing left pending. */
  const [outsideChanges, setOutsideChanges] = useState(0);
  if (product !== seen) {
    setSeen(product);
    // The URL catching up with the field is not a change from outside.
    if (product !== written) {
      setText(product ?? "");
      setWritten(product);
      setOutsideChanges((count) => count + 1);
    }
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A write still pending from earlier typing would undo a change from
  // outside, or land on the next page once this one goes away. Cleared as
  // the change commits, before the timer can fire.
  useLayoutEffect(() => () => clearTimeout(timer.current), [outsideChanges]);

  function onTextChange(next: string) {
    setText(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const trimmed = next.trim() === "" ? undefined : next.trim();
      setWritten(trimmed);
      write(trimmed);
    }, FILTER_DELAY_MS);
  }

  return { text, onTextChange, product };
}

/** One day's tickets: the totals tiles and the list, both netted of returns. */
function DayReceipts({ day, filter }: { day: string; filter: ProductFilter }) {
  const { from, to } = localDayRange(day);
  const settingsQuery = useSettings();
  const invoicesQuery = useQuery(
    convexQuery(api.invoices.listInvoices, { from, to }),
  );
  const salesQuery = useQuery(
    convexQuery(api.sales.listSales, { from, to }),
  );
  // For the filter to read any label of a scale-sold article; until they
  // arrive, a label still finds the lines it was printed on.
  const { data: scaleTemplates } = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );

  // Settings are waited for too: a ticket printed before they arrive would
  // go out without the business header.
  const invoiceRows = invoicesQuery.data;
  const saleRows = salesQuery.data;
  const settings = settingsQuery.data;
  if (!invoiceRows || !saleRows || !settings) {
    return (
      <QueryPending
        queries={[settingsQuery, invoicesQuery, salesQuery]}
        message="No se pudieron cargar los comprobantes."
      />
    );
  }
  const truncated =
    invoiceRows.length > DAY_LIMIT || saleRows.length > DAY_LIMIT;
  const invoices = invoiceRows.slice(0, DAY_LIMIT);
  const sales = saleRows.slice(0, DAY_LIMIT);

  const receipts = mergeReceipts(invoices, sales, businessInfo(settings));
  const shown: ReceiptRow[] =
    filter.product === undefined
      ? receipts.map((receipt) => ({ receipt }))
      : receiptsWithProduct(receipts, filter.product, scaleTemplates);
  const issuer = issuerFromSettings(settings);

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
            <div className="flex flex-col gap-4">
              <Input
                type="search"
                placeholder="Buscar un producto por nombre o código…"
                aria-label="Buscar un producto en los comprobantes del día"
                className="sm:max-w-xs"
                value={filter.text}
                onChange={(event) => filter.onTextChange(event.target.value)}
              />
              {filter.product !== undefined && (
                <p className="text-sm text-muted-foreground">
                  {shown.length === 0
                    ? `Ningún comprobante del día tiene «${filter.product}».`
                    : `${shown.length} de ${receipts.length} comprobantes tienen «${filter.product}».`}
                </p>
              )}
              {shown.length > 0 && (
                <ReceiptList
                  rows={shown}
                  business={businessInfo(settings)}
                  issuer={issuer}
                />
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

/**
 * A receipt on the list; with the product filter on, also the lines of the
 * product, which the row lists and the detail highlights.
 */
interface ReceiptRow {
  receipt: Receipt;
  lines?: number[];
}

/** The day's receipts as cards on narrow screens and as a table on wide ones. */
function ReceiptList({
  rows,
  business,
  issuer,
}: {
  rows: ReceiptRow[];
  business: BusinessInfo;
  issuer: Issuer | undefined;
}) {
  const { visible, table, more } = useReceiptPage(rows);
  const [openKey, setOpenKey] = useState<string | undefined>();
  const toggle = (key: string) =>
    setOpenKey((current) => (current === key ? undefined : key));
  /** The ticket whose return dialog is open. */
  const [returning, setReturning] = useState<Receipt | undefined>();
  /** The ticket without invoice whose factura dialog is open. */
  const [invoicing, setInvoicing] = useState<Receipt | undefined>();
  // An exchange is charged on the register, which takes it from here. One
  // whose return was sent (and may be recorded) is waiting there for its
  // new sale, and must not be replaced by another.
  const navigate = useNavigate();
  const { orgId } = Route.useRouteContext();
  const pendingExchange = useExchange(orgId);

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
        onExchange={
          pendingExchange?.returned || pendingExchange?.attempt
            ? undefined
            : (exchange) => {
                saveExchange(orgId, exchange);
                void navigate({ to: "/" });
              }
        }
      />
      {!table ? (
        <div className="flex flex-col gap-3">
          {visible.map(({ receipt, lines }) => (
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
                  {lines && <MatchedLines receipt={receipt} lines={lines} />}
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
                onInvoice={issuer ? () => setInvoicing(receipt) : undefined}
              />
              {openKey === receipt.key && (
                <ReceiptDetail receipt={receipt} highlight={lines} />
              )}
            </div>
          ))}
        </div>
      ) : (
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
            {visible.map(({ receipt, lines }) => {
              const open = openKey === receipt.key;
              return (
                <ReceiptRows
                  key={receipt.key}
                  receipt={receipt}
                  lines={lines}
                  open={open}
                  onToggle={() => toggle(receipt.key)}
                  onReturn={() => setReturning(receipt)}
                  onInvoice={issuer ? () => setInvoicing(receipt) : undefined}
                />
              );
            })}
          </TableBody>
        </Table>
      )}
      {more}
    </>
  );
}

/** One receipt as a table row, plus its detail row while expanded. */
function ReceiptRows({
  receipt,
  lines,
  open,
  onToggle,
  onReturn,
  onInvoice,
}: {
  receipt: Receipt;
  lines: number[] | undefined;
  open: boolean;
  onToggle: () => void;
  onReturn: () => void;
  onInvoice?: () => void;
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
          {lines && <MatchedLines receipt={receipt} lines={lines} />}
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
            <ReceiptDetail receipt={receipt} highlight={lines} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** The filtered product's lines on a receipt, as "2 × Yerba 1kg", without opening it. */
function MatchedLines({ receipt, lines }: { receipt: Receipt; lines: number[] }) {
  return (
    <p className="text-xs text-muted-foreground">
      {lines
        .map((index) => {
          const item = receipt.items[index]!;
          return `${item.quantity} × ${item.name}`;
        })
        .join(" · ")}
    </p>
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
  onInvoice?: () => void;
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
      {onInvoice && receipt.invoiceable && (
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
          title="Devolver o cambiar productos de este ticket"
        >
          <Undo2 />
          Devolver o cambiar
        </Button>
      )}
    </div>
  );
}
