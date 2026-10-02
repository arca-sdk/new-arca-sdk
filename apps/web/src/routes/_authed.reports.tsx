import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { businessInfo } from "@arca-sdk/print/lib/receipt";
import {
  previousRange,
  summarizeDays,
  type DailyTotals,
  type PeriodSummary,
} from "@arca-sdk/core/analytics";
import {
  formatCents,
  formatIsoDate,
  isoDatesBetween,
} from "@arca-sdk/core/format";
import { DailyCloseCard } from "@arca-sdk/reports/components/daily-close-card";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { ReportPage } from "@arca-sdk/reports/components/report-page";
import { SalesCharts } from "@arca-sdk/reports/components/sales-charts";
import { StatTile } from "@arca-sdk/reports/components/stat-tile";
import { changeLabel } from "@arca-sdk/reports/lib/periods";
import { validateReportSearch } from "@arca-sdk/reports/lib/search";
import { settingsQueryOptions } from "#/lib/queries";

/**
 * The range lives in the URL (`/reports?from=2026-09-01&to=2026-09-30`) so
 * a reload or a shared link lands on the same report; no range means the
 * current month to date.
 */
export const Route = createFileRoute("/_authed/reports")({
  validateSearch: validateReportSearch,
  component: ReportsPage,
});

function ReportsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ReportPage
      description="Cuánto se vendió y cuándo, para un período. Los totales salen de las facturas aprobadas, menos sus notas de crédito, y de las ventas sin factura."
      search={search}
      onChange={(range) => navigate({ search: range })}
    >
      {({ from, to }) => (
        <Authenticated>
          <Report key={`${from}:${to}`} from={from} to={to} />
        </Authenticated>
      )}
    </ReportPage>
  );
}

/**
 * A stored day in the shape the shared summary reads. The web app bills
 * amounts, not products, so there are no units, discounts or payment
 * methods to add up.
 */
function asDailyTotals(row: Doc<"dailyTotals">): DailyTotals {
  return { ...row, discountCents: 0, units: 0, payments: [] };
}

function Report({ from, to }: { from: string; to: string }) {
  const previous = previousRange(from, to);
  const settingsQuery = useQuery(settingsQueryOptions);
  const dailyQuery = useQuery(
    convexQuery(api.analytics.listDailyTotals, { fromDay: from, toDay: to }),
  );
  const previousQuery = useQuery(
    convexQuery(api.analytics.listDailyTotals, {
      fromDay: previous.fromDay,
      toDay: previous.toDay,
    }),
  );
  const failed = [settingsQuery, dailyQuery, previousQuery].find(
    (query) => query.isError,
  );
  if (failed) {
    return (
      <QueryError
        message="No se pudo cargar el informe"
        error={failed.error}
        onRetry={() => void failed.refetch()}
      />
    );
  }
  const settings = settingsQuery.data;
  const dailyRows = dailyQuery.data;
  const previousRows = previousQuery.data;
  if (!dailyRows || !previousRows || !settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  const rows = dailyRows.map(asDailyTotals);
  const days = isoDatesBetween(from, to);
  const summary = summarizeDays(rows);
  const previousSummary = summarizeDays(previousRows.map(asDailyTotals));

  return (
    <>
      <Summary
        summary={summary}
        previous={previousSummary}
        days={days.length}
        previousLabel={`${formatIsoDate(previous.fromDay)} – ${formatIsoDate(previous.toDay)}`}
      />
      <DailyCloseCard
        from={from}
        to={to}
        summary={summary}
        business={businessInfo(settings)}
        description="Los totales del día, con y sin factura, en la impresora térmica, para contar la caja."
      />
      <SalesCharts rows={rows} days={days} summary={summary} />
    </>
  );
}

function Summary({
  summary,
  previous,
  days,
  previousLabel,
}: {
  summary: PeriodSummary;
  previous: PeriodSummary;
  days: number;
  previousLabel: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Ventas"
          value={formatCents(summary.revenueCents)}
          detail={`${formatCents(summary.salesCents)} sin factura`}
          change={changeLabel(summary.revenueCents, previous.revenueCents)}
        />
        <StatTile
          label="Facturado"
          value={formatCents(summary.invoicedCents)}
          detail={
            summary.revenueCents > 0
              ? `${((100 * summary.invoicedCents) / summary.revenueCents).toFixed(1)}% de las ventas`
              : "sin ventas"
          }
          change={changeLabel(summary.invoicedCents, previous.invoicedCents)}
        />
        <StatTile
          label="Tickets"
          value={String(summary.tickets)}
          detail={`${(summary.tickets / days).toFixed(1)} por día`}
          change={changeLabel(summary.tickets, previous.tickets)}
        />
        <StatTile
          label="Ticket promedio"
          value={formatCents(summary.averageTicketCents)}
          detail="lo cobrado dividido los tickets"
          change={changeLabel(summary.averageTicketCents, previous.averageTicketCents)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Variación contra el período anterior de igual duración ({previousLabel}).
      </p>
    </div>
  );
}
