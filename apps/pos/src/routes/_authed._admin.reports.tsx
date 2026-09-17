import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated, usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { BarChart, type BarDatum } from "@arca-sdk/ui/components/bar-chart";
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
  buildDailyCloseTicket,
  type BusinessInfo,
} from "@arca-sdk/print/lib/receipt";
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
  formatIsoDateShort,
  formatMonth,
  formatMonthShort,
  formatTimestamp,
  isIsoDate,
  isoDatesBetween,
  monthDayRange,
  monthOf,
  shiftIsoDate,
} from "@arca-sdk/core/format";
import { requestErrorMessage } from "#/lib/connection.ts";
import { settingsQueryOptions } from "#/lib/queries";
import { useToday } from "@arca-sdk/ui/lib/use-today";

/**
 * The range lives in the URL (`/reports?from=2026-09-01&to=2026-09-30`) so
 * a reload or a shared link lands on the same report; no range means the
 * current month to date.
 */
export const Route = createFileRoute("/_authed/_admin/reports")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { from?: string; to?: string } => ({
    ...(typeof search.from === "string" && isIsoDate(search.from)
      ? { from: search.from }
      : {}),
    ...(typeof search.to === "string" && isIsoDate(search.to)
      ? { to: search.to }
      : {}),
  }),
  component: ReportsPage,
});

/** Mirrors DAILY_TOTALS_LIMIT / PRODUCT_SALES_LIMIT in convex/analytics.ts. */
const DAILY_LIMIT = 1100;
/**
 * Longest range the page accepts, in days: three years, which keeps the
 * day lists and the per-period queries bounded and stays under
 * DAILY_LIMIT. A wider range in the URL is refused, not silently cut.
 */
const MAX_RANGE_DAYS = 3 * 366;
const PRODUCT_LIMIT = 8000;
/** Ranking rows shown before "ver más", and the most ever shown. */
const RANKING_PAGE = 25;
const RANKING_MAX = 200;
/** A product with stock that has not sold in this long is listed as stale. */
const STALE_DAYS = 30;
/** Past this many days the sales chart groups by month instead of by day. */
const MONTHLY_CHART_FROM_DAYS = 92;

const WEEKDAY_LABELS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const WEEKDAY_NAMES = [
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
  "domingo",
];

function presets(today: string): { label: string; from: string; to: string }[] {
  const thisMonth = monthDayRange(monthOf(today));
  const lastMonth = monthDayRange(monthOf(shiftIsoDate(thisMonth.first, -1)));
  return [
    { label: "Hoy", from: today, to: today },
    { label: "Ayer", from: shiftIsoDate(today, -1), to: shiftIsoDate(today, -1) },
    { label: "7 días", from: shiftIsoDate(today, -6), to: today },
    { label: "30 días", from: shiftIsoDate(today, -29), to: today },
    { label: "Este mes", from: thisMonth.first, to: today },
    { label: "Mes anterior", from: lastMonth.first, to: lastMonth.last },
    { label: "Este año", from: `${today.slice(0, 4)}-01-01`, to: today },
  ];
}

function ReportsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = useToday();

  function goTo(next: { from: string; to: string }) {
    navigate({ search: next });
  }

  // The presets and the default range depend on the browser's day, which
  // the server render does not have.
  if (today === undefined) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const defaultRange = presets(today)[4]!;
  const from = search.from ?? defaultRange.from;
  const to = search.to ?? defaultRange.to;
  // Checked on the strings themselves, before any day list is built: a
  // hand-typed URL may span centuries.
  const rangeReversed = from > to;
  const rangeTooLong =
    !rangeReversed && to > shiftIsoDate(from, MAX_RANGE_DAYS - 1);
  const rangeValid = !rangeReversed && !rangeTooLong;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Informes</CardTitle>
          <CardDescription>
            Qué se vendió, cuánto y cuándo, para un período. Los totales
            salen de las facturas aprobadas y de las ventas sin factura.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1">
            {presets(today).map((preset) => (
              <Button
                key={preset.label}
                size="sm"
                variant={
                  preset.from === from && preset.to === to
                    ? "default"
                    : "outline"
                }
                onClick={() => goTo({ from: preset.from, to: preset.to })}
              >
                {preset.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="report-from" className="text-sm text-muted-foreground">
              Desde
            </label>
            <Input
              id="report-from"
              type="date"
              className="w-auto"
              value={from}
              max={to}
              onChange={(event) => {
                if (isIsoDate(event.target.value)) goTo({ from: event.target.value, to });
              }}
            />
            <label htmlFor="report-to" className="text-sm text-muted-foreground">
              Hasta
            </label>
            <Input
              id="report-to"
              type="date"
              className="w-auto"
              value={to}
              min={from}
              max={today}
              onChange={(event) => {
                if (isIsoDate(event.target.value)) goTo({ from, to: event.target.value });
              }}
            />
          </div>
          {rangeReversed && (
            <p className="text-sm text-destructive">
              La fecha "desde" tiene que ser anterior o igual a "hasta".
            </p>
          )}
          {rangeTooLong && (
            <p className="text-sm text-destructive">
              El período no puede superar los tres años.
            </p>
          )}
        </CardContent>
      </Card>

      {rangeValid && (
        <Authenticated>
          <Report key={`${from}:${to}`} from={from} to={to} />
        </Authenticated>
      )}
    </div>
  );
}

type DailyRow = DailyTotals;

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
    return <QueryError error={failed.error} onRetry={() => void failed.refetch()} />;
  }
  const settings = settingsQuery.data;
  const dailyRows = dailyQuery.data;
  const previousRows = previousQuery.data;
  if (!dailyRows || !previousRows || !settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  const truncated = dailyRows.length > DAILY_LIMIT;
  const rows = dailyRows.slice(0, DAILY_LIMIT) as DailyRow[];
  const days = isoDatesBetween(from, to);
  const salesChartTitle =
    days.length > MONTHLY_CHART_FROM_DAYS ? "Ventas por mes" : "Ventas por día";
  const summary = summarizeDays(rows);
  const previousSummary = summarizeDays(previousRows as DailyRow[]);
  const business: BusinessInfo = settings.configured
    ? { name: settings.businessName, address: settings.businessAddress }
    : {};

  return (
    <>
      {truncated && (
        <p className="text-sm text-destructive">
          El período supera los {DAILY_LIMIT} días que el informe puede
          leer; se muestran solo los primeros.
        </p>
      )}
      <Summary
        summary={summary}
        previous={previousSummary}
        previousLabel={`${formatIsoDate(previous.fromDay)} – ${formatIsoDate(previous.toDay)}`}
      />

      {from === to && summary.tickets > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Cierre de caja</CardTitle>
            <CardDescription>
              Los totales del día por medio de pago, en la impresora térmica,
              para contar la caja.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PrintTicketButton
              buildTicket={(width) =>
                buildDailyCloseTicket(
                  {
                    day: formatIsoDate(from),
                    tickets: summary.tickets,
                    revenueCents: summary.revenueCents,
                    invoicedCents: summary.invoicedCents,
                    salesCents: summary.salesCents,
                    discountCents: summary.discountCents,
                    units: summary.units,
                    payments: paymentRows(summary),
                  },
                  business,
                  width,
                )
              }
              showWidthToggle
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{salesChartTitle}</CardTitle>
          <CardDescription>
            Lo cobrado en el período, con y sin factura
            {days.length > MONTHLY_CHART_FROM_DAYS ? ", agrupado por mes." : ", día por día."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BarChart
            title={salesChartTitle}
            data={salesOverTime(rows, days)}
            format={formatCents}
            height={180}
          />
        </CardContent>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Por hora</CardTitle>
            <CardDescription>Tickets según la hora del día.</CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart
              title="Tickets por hora"
              data={summary.hours.map((slot, hour) => ({
                label: `${hour}`,
                detail: `${hour}:00 a ${hour}:59 · ${formatCents(slot.cents)}`,
                value: slot.tickets,
              }))}
              format={(value) => `${value} ticket(s)`}
              maxLabels={8}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Por día de la semana</CardTitle>
            <CardDescription>Lo cobrado según el día de la semana.</CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart
              title="Ventas por día de la semana"
              data={summary.weekdays.map((slot, weekday) => ({
                label: WEEKDAY_LABELS[weekday]!,
                detail: `${WEEKDAY_NAMES[weekday]} · ${slot.tickets} ticket(s)`,
                value: slot.cents,
              }))}
              format={formatCents}
            />
          </CardContent>
        </Card>
      </div>

      <Payments summary={summary} />
      <Ranking from={from} to={to} daysInPeriod={days.length} />
      <StaleStock />
    </>
  );
}

/** The daily rows as chart bars, one per day (or per month for a long range), gaps filled with zeros. */
function salesOverTime(rows: DailyRow[], days: string[]): BarDatum[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  if (days.length <= MONTHLY_CHART_FROM_DAYS) {
    return days.map((day) => {
      const row = byDay.get(day);
      return {
        label: formatIsoDateShort(day),
        detail: `${formatIsoDate(day)} · ${row?.tickets ?? 0} ticket(s)`,
        value: row?.revenueCents ?? 0,
      };
    });
  }
  const months = new Map<string, { cents: number; tickets: number }>();
  for (const day of days) {
    const month = monthOf(day);
    const row = byDay.get(day);
    const slot = months.get(month) ?? { cents: 0, tickets: 0 };
    slot.cents += row?.revenueCents ?? 0;
    slot.tickets += row?.tickets ?? 0;
    months.set(month, slot);
  }
  return [...months.entries()].map(([month, slot]) => ({
    label: formatMonthShort(month),
    detail: `${formatMonth(month)} · ${slot.tickets} ticket(s)`,
    value: slot.cents,
  }));
}

/**
 * A query that failed, with a way to try again. The report queries do not
 * throw to the route, so without this a failed one would sit on "Cargando…"
 * forever.
 */
function QueryError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p className="text-destructive">
        No se pudo cargar el informe: {requestErrorMessage(error)}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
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
        <Tile
          label="Ventas"
          value={formatCents(summary.revenueCents)}
          detail={`${formatCents(summary.invoicedCents)} facturado · ${formatCents(summary.salesCents)} sin factura`}
          delta={delta(summary.revenueCents, previous.revenueCents)}
        />
        <Tile
          label="Tickets"
          value={String(summary.tickets)}
          detail={`${summary.units} unidad(es) · ${summary.unitsPerTicket.toFixed(1)} por ticket`}
          delta={delta(summary.tickets, previous.tickets)}
        />
        <Tile
          label="Ticket promedio"
          value={formatCents(summary.averageTicketCents)}
          detail="lo cobrado dividido los tickets"
          delta={delta(summary.averageTicketCents, previous.averageTicketCents)}
        />
        <Tile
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
          delta={delta(summary.discountCents, previous.discountCents)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Variación contra el período anterior de igual duración ({previousLabel}).
      </p>
    </div>
  );
}

/** Percent change against the previous period, or undefined when there is nothing to compare. */
function delta(current: number, previous: number): number | undefined {
  if (previous <= 0) return undefined;
  return ((current - previous) / previous) * 100;
}

function Tile({
  label,
  value,
  detail,
  delta,
}: {
  label: string;
  value: string;
  detail: string;
  delta: number | undefined;
}) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-0.5 px-4 text-xs text-muted-foreground">
        <span>{detail}</span>
        <span className="tabular-nums">
          {delta === undefined
            ? "sin período anterior"
            : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta).toFixed(1)}% vs. anterior`}
        </span>
      </CardContent>
    </Card>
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
            error={failedPeriod.error}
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
