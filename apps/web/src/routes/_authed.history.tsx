import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { businessInfo } from "@arca-sdk/print/lib/receipt";
import { localDayRange } from "@arca-sdk/core/format";
import { DayPage } from "@arca-sdk/reports/components/day-page";
import { DayTotals } from "@arca-sdk/reports/components/day-totals";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { sumReceipts } from "@arca-sdk/reports/lib/receipts";
import { validateDaySearch } from "@arca-sdk/reports/lib/search";
import { ReceiptList } from "#/components/receipt-list";
import { settingsQueryOptions } from "#/lib/queries";
import { mergeReceipts } from "#/lib/receipts";
import type { InvoiceRow, SaleRow } from "#/lib/types";

/**
 * The day shown lives in the URL (`/history?date=2026-09-13`), so a reload
 * or a shared link lands on the same day; no date means today.
 */
export const Route = createFileRoute("/_authed/history")({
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
      description="Las facturas, las notas de crédito y las ventas sin factura de un día, para consultar, reimprimir, anular o facturar."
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

  return (
    <>
      {/* Notas de crédito come out of the invoiced total; the tiles add up
          what was loaded, so a cut list means cut totals too. */}
      <DayTotals sums={sumReceipts(receipts)} partial={truncated} />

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
          <ReceiptList
            receipts={receipts}
            settings={settings}
            when="time"
            empty={
              <p className="text-sm text-muted-foreground">
                No hay comprobantes ese día.
              </p>
            }
          />
        </CardContent>
      </Card>
    </>
  );
}
