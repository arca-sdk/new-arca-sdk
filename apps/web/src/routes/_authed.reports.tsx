import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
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
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildDailyCloseTicket,
  businessInfo,
} from "@arca-sdk/print/lib/receipt";
import {
  previousRange,
  summarizeDays,
  type DailyTotals,
  type PeriodSummary,
} from "@arca-sdk/core/analytics";
import {
  formatCents,
  formatIsoDate,
  formatIsoDateShort,
  formatMonth,
  formatMonthShort,
  isIsoDate,
  isoDatesBetween,
  monthDayRange,
  monthOf,
  shiftIsoDate,
} from "@arca-sdk/core/format";
import { settingsQueryOptions } from "#/lib/queries";
import { useToday } from "#/lib/use-today";

/**
 * The range lives in the URL (`/reports?from=2026-09-01&to=2026-09-30`) so
 * a reload or a shared link lands on the same report; no range means the
 * current month to date.
 */
export const Route = createFileRoute("/_authed/reports")({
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

/** Mirrors DAILY_TOTALS_LIMIT in convex/analytics.ts. */
const DAILY_LIMIT = 1100;
/**
 * Longest range the page accepts, in days: three years, which keeps the
 * day lists bounded and stays under DAILY_LIMIT. A wider range in the URL
 * is refused, not silently cut.
 */
const MAX_RANGE_DAYS = 3 * 366;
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
            Cuánto se vendió y cuándo, para un período. Los totales salen de
            las facturas aprobadas, menos sus notas de crédito, y de las
            ventas sin factura.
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
    return <QueryError error={failed.error} onRetry={() => void failed.refetch()} />;
  }
  const settings = settingsQuery.data;
  const dailyRows = dailyQuery.data;
  const previousRows = previousQuery.data;
  if (!dailyRows || !previousRows || !settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  const truncated = dailyRows.length > DAILY_LIMIT;
  const rows = dailyRows.slice(0, DAILY_LIMIT).map(asDailyTotals);
  const days = isoDatesBetween(from, to);
  const salesChartTitle =
    days.length > MONTHLY_CHART_FROM_DAYS ? "Ventas por mes" : "Ventas por día";
  const summary = summarizeDays(rows);
  const previousSummary = summarizeDays(previousRows.map(asDailyTotals));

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
        days={days.length}
        previousLabel={`${formatIsoDate(previous.fromDay)} – ${formatIsoDate(previous.toDay)}`}
      />

      {from === to && summary.tickets > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Cierre de caja</CardTitle>
            <CardDescription>
              Los totales del día, con y sin factura, en la impresora térmica,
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
                    payments: [],
                  },
                  businessInfo(settings),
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
    </>
  );
}

/** The daily rows as chart bars, one per day (or per month for a long range), gaps filled with zeros. */
function salesOverTime(rows: DailyTotals[], days: string[]): BarDatum[] {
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
        No se pudo cargar el informe:{" "}
        {error instanceof Error ? error.message : String(error)}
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
        <Tile
          label="Ventas"
          value={formatCents(summary.revenueCents)}
          detail={`${formatCents(summary.salesCents)} sin factura`}
          delta={delta(summary.revenueCents, previous.revenueCents)}
        />
        <Tile
          label="Facturado"
          value={formatCents(summary.invoicedCents)}
          detail={
            summary.revenueCents > 0
              ? `${((100 * summary.invoicedCents) / summary.revenueCents).toFixed(1)}% de las ventas`
              : "sin ventas"
          }
          delta={delta(summary.invoicedCents, previous.invoicedCents)}
        />
        <Tile
          label="Tickets"
          value={String(summary.tickets)}
          detail={`${(summary.tickets / days).toFixed(1)} por día`}
          delta={delta(summary.tickets, previous.tickets)}
        />
        <Tile
          label="Ticket promedio"
          value={formatCents(summary.averageTicketCents)}
          detail="lo cobrado dividido los tickets"
          delta={delta(summary.averageTicketCents, previous.averageTicketCents)}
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
