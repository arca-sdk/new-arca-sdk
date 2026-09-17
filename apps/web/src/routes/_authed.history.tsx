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
import { DayPicker } from "@arca-sdk/ui/components/day-picker";
import { StatCard } from "@arca-sdk/ui/components/stat-card";
import { useToday } from "@arca-sdk/ui/lib/use-today";
import { isCreditNoteType } from "@arca-sdk/core/invoice";
import { formatCents, isIsoDate, localDayRange } from "@arca-sdk/core/format";
import { NotConfiguredCard } from "#/components/not-configured-card";
import { ReceiptHistory } from "#/components/receipt-history";
import { settingsQueryOptions } from "#/lib/queries";
import type { ConfiguredSettings } from "#/lib/receipts";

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

function HistoryPage() {
  const { date } = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = useToday();
  const { data: settings } = useQuery(settingsQueryOptions);

  function goTo(next: string) {
    navigate({ search: next === today ? {} : { date: next } });
  }

  // The day comes from the browser's clock, which the server render does
  // not have; nothing date-dependent renders until it is known.
  if (!settings || today === undefined) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  if (!settings.configured) return <NotConfiguredCard />;
  const day = date ?? today;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Comprobantes</CardTitle>
          <CardDescription>
            Las facturas, notas de crédito y ventas sin factura de un día,
            para consultar, reimprimir o anular.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DayPicker day={day} today={today} onChange={goTo} />
        </CardContent>
      </Card>

      {/* Both queries need the Clerk identity on the Convex socket. */}
      <Authenticated>
        <DayReceipts key={day} day={day} settings={settings} />
      </Authenticated>
    </div>
  );
}

function DayReceipts({
  day,
  settings,
}: {
  day: string;
  settings: ConfiguredSettings;
}) {
  const { from, to } = localDayRange(day);
  const { data: invoiceRows } = useQuery(
    convexQuery(api.invoices.listInvoices, { from, to }),
  );
  const { data: saleRows } = useQuery(
    convexQuery(api.sales.listSales, { from, to }),
  );

  if (!invoiceRows || !saleRows) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const truncated =
    invoiceRows.length > DAY_LIMIT || saleRows.length > DAY_LIMIT;
  const invoices = invoiceRows.slice(0, DAY_LIMIT);
  const sales = saleRows.slice(0, DAY_LIMIT);

  const approved = invoices.filter((row) => row.status === "approved");
  const rejectedCount = invoices.length - approved.length;
  const creditNotes = approved.filter((row) => isCreditNoteType(row.voucherType));
  const facturaCount = approved.length - creditNotes.length;
  // Notas de crédito take back what their facturas billed.
  const invoicedCents = approved.reduce((sum, row) => {
    const cents = Math.round(row.amount * 100);
    return isCreditNoteType(row.voucherType) ? sum - cents : sum + cents;
  }, 0);
  const salesCents = sales.reduce((sum, row) => sum + row.totalCents, 0);
  // The tiles add up what was loaded, so a cut list means cut totals too.
  const partial = truncated ? " (parcial)" : "";

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label={`Facturado${partial}`}
          value={formatCents(invoicedCents)}
          detail={[
            `${facturaCount} factura(s)`,
            creditNotes.length > 0 && `${creditNotes.length} nota(s) de crédito`,
            rejectedCount > 0 && `${rejectedCount} rechazada(s)`,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
        <StatCard
          label={`Sin factura${partial}`}
          value={formatCents(salesCents)}
          detail={`${sales.length} venta(s)`}
        />
        <StatCard
          label={`Total del día${partial}`}
          value={formatCents(invoicedCents + salesCents)}
          detail={`${approved.length + sales.length} comprobante(s)`}
        />
      </div>

      <ReceiptHistory
        settings={settings}
        invoices={invoices}
        sales={sales}
        timeOnly
        title="Comprobantes del día"
        description={
          truncated
            ? `El día tiene más de ${DAY_LIMIT} comprobantes; se muestran los últimos ${DAY_LIMIT} de cada tipo y los totales de arriba solo suman esos.`
            : undefined
        }
        emptyMessage="No hay comprobantes ese día."
      />
    </>
  );
}
