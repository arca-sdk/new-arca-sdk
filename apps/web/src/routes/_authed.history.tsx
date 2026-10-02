import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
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
import { businessInfo } from "@arca-sdk/print/lib/receipt";
import {
  formatCents,
  isIsoDate,
  localDayRange,
  shiftIsoDate,
} from "@arca-sdk/core/format";
import { QueryError } from "#/components/query-error";
import { ReceiptList } from "#/components/receipt-list";
import { settingsQueryOptions } from "#/lib/queries";
import { mergeReceipts, sumReceipts } from "#/lib/receipts";
import type { InvoiceRow, SaleRow } from "#/lib/types";
import { useToday } from "#/lib/use-today";

/**
 * The day shown lives in the URL (`/history?date=2026-09-13`), so a reload
 * or a shared link lands on the same day; no date means today.
 */
export const Route = createFileRoute("/_authed/history")({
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

/** The day picker and, under it, that day's receipts. */
function HistoryPage() {
  const { date } = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = useToday();

  /** Shows another day; today is the URL without a date. */
  function goTo(next: string) {
    navigate({ search: next === today ? {} : { date: next } });
  }

  // The day comes from the browser's clock, which the server render does
  // not have; nothing date-dependent renders until it is known.
  if (today === undefined) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const day = date ?? today;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Comprobantes</CardTitle>
          <CardDescription>
            Las facturas, las notas de crédito y las ventas sin factura de un
            día, para consultar, reimprimir o anular.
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

/** One day's receipts: the totals tiles and the list, both net of notas de crédito. */
function DayReceipts({ day }: { day: string }) {
  const { from, to } = localDayRange(day);
  const settingsQuery = useQuery(settingsQueryOptions);
  const invoicesQuery = useQuery(
    convexQuery(api.invoices.listInvoicesBetween, { from, to }),
  );
  const salesQuery = useQuery(
    convexQuery(api.sales.listSalesBetween, { from, to }),
  );
  const failed = [settingsQuery, invoicesQuery, salesQuery].find(
    (query) => query.isError,
  );
  if (failed) {
    return (
      <QueryError
        message="No se pudieron cargar los comprobantes"
        error={failed.error}
        onRetry={() => void failed.refetch()}
      />
    );
  }
  const settings = settingsQuery.data;
  const invoiceRows = invoicesQuery.data;
  const saleRows = salesQuery.data;

  // Settings are waited for too: a ticket printed before they arrive would
  // go out without the business header.
  if (!invoiceRows || !saleRows || !settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const truncated =
    invoiceRows.length > DAY_LIMIT || saleRows.length > DAY_LIMIT;
  const receipts = mergeReceipts(
    invoiceRows.slice(0, DAY_LIMIT) as InvoiceRow[],
    saleRows.slice(0, DAY_LIMIT) as SaleRow[],
    businessInfo(settings),
  );

  // Notas de crédito come out of the invoiced total.
  const sums = sumReceipts(receipts);
  // The tiles add up what was loaded, so a cut list means cut totals too.
  const partial = truncated ? " (parcial)" : "";

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Summary
          label={`Facturado${partial}`}
          value={formatCents(sums.invoicedCents)}
          detail={`${sums.invoices} factura(s)${
            sums.creditNotes > 0 ? ` · ${sums.creditNotes} nota(s) de crédito` : ""
          }${sums.rejected > 0 ? ` · ${sums.rejected} rechazada(s)` : ""}`}
        />
        <Summary
          label={`Sin factura${partial}`}
          value={formatCents(sums.salesCents)}
          detail={`${sums.sales} venta(s)`}
        />
        <Summary
          label={`Total del día${partial}`}
          value={formatCents(sums.invoicedCents + sums.salesCents)}
          detail={`${sums.invoices + sums.sales} ticket(s)`}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Comprobantes del día</CardTitle>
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
            <ReceiptList receipts={receipts} settings={settings} when="time" />
          )}
        </CardContent>
      </Card>
    </>
  );
}

/** One totals tile: a label, the amount and a line of detail. */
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
