import type { ReactNode } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  defaultReportRange,
  reportRangeProblem,
  type ReportRange,
} from "../lib/periods.ts";
import { useToday } from "../lib/use-today.ts";
import { ReportRangePicker } from "./report-range-picker.tsx";

/**
 * The Informes page: its title, the period picker and, under them, what
 * `children` renders for the period, only once the range can be shown
 * (see reportRangeProblem). The presets and the default range depend on
 * the browser's day, which the server render does not have.
 */
export function ReportPage({
  description,
  search,
  onChange,
  children,
}: {
  description: string;
  /** The range in the URL; a missing end falls back to the month to date. */
  search: { from?: string; to?: string };
  onChange: (range: ReportRange) => void;
  children: (range: ReportRange) => ReactNode;
}) {
  const today = useToday();
  if (today === undefined) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const defaultRange = defaultReportRange(today);
  const from = search.from ?? defaultRange.from;
  const to = search.to ?? defaultRange.to;
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Informes</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <ReportRangePicker today={today} from={from} to={to} onChange={onChange} />
        </CardContent>
      </Card>
      {reportRangeProblem(from, to) === undefined && children({ from, to })}
    </div>
  );
}
