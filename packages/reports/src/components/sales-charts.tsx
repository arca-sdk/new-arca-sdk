import { BarChart } from "@arca-sdk/ui/components/bar-chart";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import type { DailyTotals, PeriodSummary } from "@arca-sdk/core/analytics";
import { formatCents } from "@arca-sdk/core/format";
import { MONTHLY_CHART_FROM_DAYS, salesOverTime } from "../lib/periods.ts";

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

/**
 * A report's charts: what was charged day by day (month by month for a
 * long range), and the tickets by hour and the money by weekday.
 */
export function SalesCharts({
  rows,
  days,
  summary,
}: {
  /** The period's daily rollup rows. */
  rows: readonly Pick<DailyTotals, "day" | "tickets" | "revenueCents">[];
  /** Every day of the period, so the chart shows the days without sales too. */
  days: readonly string[];
  summary: PeriodSummary;
}) {
  const monthly = days.length > MONTHLY_CHART_FROM_DAYS;
  const dailyAverageCents = days.length
    ? Math.round(summary.revenueCents / days.length) || 0
    : 0;
  const salesChartTitle = monthly ? "Ventas por mes" : "Ventas por día";
  return (
    <>
      <Card>
        <CardHeader className="flex flex-wrap justify-between gap-3">
          <div className="grid gap-1">
            <CardTitle>{salesChartTitle}</CardTitle>
            <CardDescription>
              Lo cobrado en el período, con y sin factura
              {monthly ? ", agrupado por mes." : ", día por día."}
            </CardDescription>
          </div>
          <div className="sm:text-right">
            <CardDescription>Promedio diario de ventas</CardDescription>
            <p className="text-xl font-medium tabular-nums">
              {formatCents(dailyAverageCents)}
            </p>
          </div>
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
