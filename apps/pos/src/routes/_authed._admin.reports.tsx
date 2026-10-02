import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated, usePaginatedQuery } from "convex/react";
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
import type { BusinessInfo } from "@arca-sdk/print/lib/receipt";
import {
  daysOfCover,
  periodKeysForRange,
  previousRange,
  rankProducts,
  summarizeDays,
  type DailyTotals,
  type PeriodSummary,
  type RankedProduct,
} from "@arca-sdk/core/analytics";
import { paymentMethodLabel } from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatIsoDate,
  formatTimestamp,
  isoDatesBetween,
} from "@arca-sdk/core/format";
import { DailyCloseCard } from "@arca-sdk/reports/components/daily-close-card";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { ReportPage } from "@arca-sdk/reports/components/report-page";
import { SalesCharts } from "@arca-sdk/reports/components/sales-charts";
import { StatTile } from "@arca-sdk/reports/components/stat-tile";
import { changeLabel } from "@arca-sdk/reports/lib/periods";
import { validateReportSearch } from "@arca-sdk/reports/lib/search";
import { requestErrorMessage } from "#/lib/connection.ts";
import { settingsQueryOptions } from "#/lib/queries";

/**
 * The range lives in the URL (`/reports?from=2026-09-01&to=2026-09-30`) so
 * a reload or a shared link lands on the same report; no range means the
 * current month to date.
 */
export const Route = createFileRoute("/_authed/_admin/reports")({
  validateSearch: validateReportSearch,
  component: ReportsPage,
});

/**
 * Mirrors PRODUCT_SALES_LIMIT in convex/analytics.ts. The daily rows need
 * no such check: the longest range a report accepts (MAX_REPORT_RANGE_DAYS)
 * stays under DAILY_TOTALS_LIMIT, so that read is never cut.
 */
const PRODUCT_LIMIT = 8000;
/** Ranking rows shown before "ver más", and the most ever shown. */
const RANKING_PAGE = 25;
const RANKING_MAX = 200;
/** A product with stock that has not sold in this long is listed as stale. */
const STALE_DAYS = 30;

function ReportsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ReportPage
      description="Qué se vendió, cuánto y cuándo, para un período. Los totales salen de las facturas aprobadas y de las ventas sin factura."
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
        describe={requestErrorMessage}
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

  const rows = dailyRows as DailyTotals[];
  const days = isoDatesBetween(from, to);
  const summary = summarizeDays(rows);
  const previousSummary = summarizeDays(previousRows as DailyTotals[]);
  const business: BusinessInfo = settings.configured
    ? { name: settings.businessName, address: settings.businessAddress }
    : {};

  return (
    <>
      <Summary
        summary={summary}
        previous={previousSummary}
        previousLabel={`${formatIsoDate(previous.fromDay)} – ${formatIsoDate(previous.toDay)}`}
      />

      <DailyCloseCard
        from={from}
        to={to}
        summary={summary}
        business={business}
        description="Los totales del día por medio de pago, en la impresora térmica, para contar la caja."
        extra={{
          units: summary.units,
          discountCents: summary.discountCents,
          payments: paymentRows(summary),
        }}
      />

      <SalesCharts rows={rows} days={days} summary={summary} />

      <Payments summary={summary} />
      <Ranking from={from} to={to} daysInPeriod={days.length} />
      <StaleStock />
    </>
  );
}

function Summary({
  summary,
  previous,
  previousLabel,
}: {
  summary: PeriodSummary;
  previous: PeriodSummary;
  previousLabel: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Ventas"
          value={formatCents(summary.revenueCents)}
          detail={`${formatCents(summary.invoicedCents)} facturado · ${formatCents(summary.salesCents)} sin factura`}
          change={changeLabel(summary.revenueCents, previous.revenueCents)}
        />
        <StatTile
          label="Tickets"
          value={String(summary.tickets)}
          detail={`${summary.units} unidad(es) · ${summary.unitsPerTicket.toFixed(1)} por ticket`}
          change={changeLabel(summary.tickets, previous.tickets)}
        />
        <StatTile
          label="Ticket promedio"
          value={formatCents(summary.averageTicketCents)}
          detail="lo cobrado dividido los tickets"
          change={changeLabel(summary.averageTicketCents, previous.averageTicketCents)}
        />
        <StatTile
          label="Descuentos"
          value={formatCents(summary.discountCents)}
          detail={
            summary.revenueCents + summary.discountCents > 0
              ? `${(
                  (100 * summary.discountCents) /
                  (summary.revenueCents + summary.discountCents)
                ).toFixed(1)}% del precio de lista`
              : "sin ventas"
          }
          change={changeLabel(summary.discountCents, previous.discountCents)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Variación contra el período anterior de igual duración ({previousLabel}).
      </p>
    </div>
  );
}

/**
 * One labelled row per payment method, plus a "Sin registrar" row for the
 * tickets recorded before the register asked, so the rows always add up to
 * the period's revenue. Shared by the on-screen table and the printed close.
 */
function paymentRows(
  summary: PeriodSummary,
): { label: string; tickets: number; cents: number }[] {
  const recordedCents = summary.payments.reduce((sum, slot) => sum + slot.cents, 0);
  const recordedTickets = summary.payments.reduce(
    (sum, slot) => sum + slot.tickets,
    0,
  );
  const unrecordedCents = summary.revenueCents - recordedCents;
  return [
    ...summary.payments.map((slot) => ({
      label: paymentMethodLabel(slot.method),
      tickets: slot.tickets,
      cents: slot.cents,
    })),
    ...(unrecordedCents !== 0
      ? [
          {
            label: paymentMethodLabel(undefined),
            tickets: summary.tickets - recordedTickets,
            cents: unrecordedCents,
          },
        ]
      : []),
  ];
}

function Payments({ summary }: { summary: PeriodSummary }) {
  const rows = paymentRows(summary);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Medios de pago</CardTitle>
        <CardDescription>
          Cómo pagaron los clientes. Los tickets registrados antes de que la
          caja preguntara el medio de pago figuran como "Sin registrar".
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin ventas en el período.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Medio</TableHead>
                <TableHead className="text-right">Tickets</TableHead>
                <TableHead className="text-right">Importe</TableHead>
                <TableHead className="text-right">%</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.label}>
                  <TableCell className="font-medium">{row.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.tickets}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCents(row.cents)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {summary.revenueCents > 0
                      ? `${((100 * row.cents) / summary.revenueCents).toFixed(1)}%`
                      : "–"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function Ranking({
  from,
  to,
  daysInPeriod,
}: {
  from: string;
  to: string;
  daysInPeriod: number;
}) {
  const [by, setBy] = useState<"revenue" | "units">("revenue");
  const [shown, setShown] = useState(RANKING_PAGE);
  const periods = periodKeysForRange(from, to);
  const periodQueries = useQueries({
    queries: periods.map((period) =>
      convexQuery(api.analytics.listProductSales, { period }),
    ),
  });
  const failedPeriod = periodQueries.find((query) => query.isError);
  const loading = periodQueries.some((query) => query.data === undefined);
  const rows = periodQueries.flatMap((query) => query.data ?? []);
  const truncated = periodQueries.some(
    (query) => (query.data?.length ?? 0) > PRODUCT_LIMIT,
  );
  const ranked = loading ? [] : rankProducts(rows, by);
  const visible = ranked.slice(0, shown);

  // Stock on hand for the rows shown, to turn the pace into days of cover.
  const barcodes = visible.flatMap((row) => (row.barcode ? [row.barcode] : []));
  const { data: products } = useQuery({
    ...convexQuery(api.products.productsByBarcodes, { barcodes }),
    enabled: barcodes.length > 0,
  });
  const stockByBarcode = new Map(
    (products ?? []).map((product) => [product.barcode, product.stockQuantity]),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Productos más vendidos</CardTitle>
        <CardDescription>
          Ranking del período por importe cobrado o por unidades. Con stock
          cargado, los días de stock son las unidades en góndola divididas por
          el ritmo de venta del período.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Ordenar por">
          <Button
            size="sm"
            role="radio"
            aria-checked={by === "revenue"}
            variant={by === "revenue" ? "default" : "outline"}
            onClick={() => setBy("revenue")}
          >
            Por importe
          </Button>
          <Button
            size="sm"
            role="radio"
            aria-checked={by === "units"}
            variant={by === "units" ? "default" : "outline"}
            onClick={() => setBy("units")}
          >
            Por unidades
          </Button>
        </div>
        {truncated && (
          <p className="text-sm text-destructive">
            Algún período tiene más de {PRODUCT_LIMIT} productos distintos; el
            ranking no los cuenta a todos.
          </p>
        )}
        {failedPeriod ? (
          <QueryError
            message="No se pudo cargar el informe"
            error={failedPeriod.error}
            describe={requestErrorMessage}
            onRetry={() => void failedPeriod.refetch()}
          />
        ) : loading ? (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        ) : ranked.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin ventas en el período.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8 text-right">#</TableHead>
                  <TableHead>Producto</TableHead>
                  <TableHead className="text-right">Unidades</TableHead>
                  <TableHead className="text-right">Tickets</TableHead>
                  <TableHead className="text-right">Importe</TableHead>
                  <TableHead className="text-right">%</TableHead>
                  <TableHead className="text-right">Stock</TableHead>
                  <TableHead className="text-right">Días de stock</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row, index) => (
                  <RankingRow
                    key={row.key}
                    position={index + 1}
                    row={row}
                    stock={row.barcode ? stockByBarcode.get(row.barcode) : undefined}
                    daysInPeriod={daysInPeriod}
                  />
                ))}
              </TableBody>
            </Table>
            {ranked.length > shown && shown < RANKING_MAX && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setShown((count) => Math.min(count + RANKING_PAGE, RANKING_MAX))}
              >
                Ver más ({ranked.length - shown} restantes)
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RankingRow({
  position,
  row,
  stock,
  daysInPeriod,
}: {
  position: number;
  row: RankedProduct;
  stock: number | undefined;
  daysInPeriod: number;
}) {
  const cover = stock === undefined ? undefined : daysOfCover(stock, row.units, daysInPeriod);
  return (
    <TableRow>
      <TableCell className="text-right tabular-nums text-muted-foreground">{position}</TableCell>
      <TableCell>
        <span className="font-medium">{row.name}</span>
        {row.barcode ? (
          <span className="ml-2 font-mono text-xs text-muted-foreground">{row.barcode}</span>
        ) : (
          <span className="ml-2 text-xs text-muted-foreground">manual</span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">{row.units}</TableCell>
      <TableCell className="text-right tabular-nums">{row.tickets}</TableCell>
      <TableCell className="text-right tabular-nums">{formatCents(row.revenueCents)}</TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {(row.revenueShare * 100).toFixed(1)}%
      </TableCell>
      <TableCell className="text-right tabular-nums">{stock ?? "–"}</TableCell>
      <TableCell className="text-right tabular-nums">
        {cover === undefined ? "–" : cover < 1 ? "<1" : Math.floor(cover)}
      </TableCell>
    </TableRow>
  );
}

function StaleStock() {
  // Fixed at mount: a cutoff recomputed on every render would restart the
  // pagination on every keystroke elsewhere on the page.
  const [before] = useState(() => Date.now() - STALE_DAYS * 86_400_000);
  const { results, status, loadMore } = usePaginatedQuery(
    api.analytics.listStaleStock,
    { before },
    { initialNumItems: 20 },
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Stock sin movimiento</CardTitle>
        <CardDescription>
          Productos con stock que no se vendieron en los últimos {STALE_DAYS}{" "}
          días, del más antiguo al más reciente: plata parada en la góndola.
          Solo cuenta productos que se vendieron alguna vez desde que la caja
          registra la última venta.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {status === "LoadingFirstPage" ? (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        ) : results.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nada parado: todo lo que tiene stock se vendió hace menos de {STALE_DAYS} días.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Producto</TableHead>
                <TableHead className="text-right">Stock</TableHead>
                <TableHead className="text-right">Última venta</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {results.map((product) => (
                <TableRow key={product._id}>
                  <TableCell>
                    <span className="font-medium">{product.name}</span>
                    <span className="ml-2 font-mono text-xs text-muted-foreground">
                      {product.barcode}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {product.stockQuantity}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {product.lastSoldAt === undefined
                      ? "–"
                      : formatTimestamp(product.lastSoldAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {status === "CanLoadMore" && (
          <Button variant="outline" size="sm" className="self-start" onClick={() => loadMore(20)}>
            Ver más
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
