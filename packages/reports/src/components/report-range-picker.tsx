import { useId, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { formatMonthShort, isIsoDate, monthOf } from "@arca-sdk/core/format";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@arca-sdk/ui/components/popover";
import { DateInput } from "./date-input.tsx";
import {
  reportMonthRange,
  reportPresets,
  reportRangeProblem,
  type ReportRange,
} from "../lib/periods.ts";

interface ReportRangePickerProps extends ReportRange {
  today: string;
  onChange: (range: ReportRange) => void;
}

/**
 * Picks a report's period: the presets, a month, two dates by hand, and why the
 * range can't be shown when it can't (see reportRangeProblem).
 */
export function ReportRangePicker(props: ReportRangePickerProps) {
  const { today, from, to, onChange } = props;
  const id = useId();
  const problem = reportRangeProblem(from, to);
  const presets = reportPresets(today);
  const matches = (range: ReportRange) => range.from === from && range.to === to;
  const month = monthOf(from);
  const monthRange = reportMonthRange(month, today);
  // "Este mes" and "Mes anterior" already have their own highlighted buttons.
  const showMonth = monthRange && matches(monthRange) && !presets.some(matches);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1">
        {presets.map((preset) => (
          <Button
            key={preset.label}
            size="sm"
            variant={matches(preset) ? "default" : "outline"}
            aria-pressed={matches(preset)}
            onClick={() => onChange({ from: preset.from, to: preset.to })}
          >
            {preset.label}
          </Button>
        ))}
        <Popover>
          <PopoverTrigger
            render={<Button size="sm" variant={showMonth ? "default" : "outline"} />}
          >
            <CalendarDays data-icon="inline-start" />
            {showMonth ? (
              <>
                <span className="sr-only">Elegir mes, </span>
                <span className="capitalize">{formatMonthShort(month)}</span>
              </>
            ) : (
              "Elegir mes"
            )}
          </PopoverTrigger>
          <PopoverContent
            collisionPadding={16}
            className="@container max-h-(--available-height) w-(--available-width) overflow-y-auto sm:w-84"
          >
            <MonthGrid {...props} />
          </PopoverContent>
        </Popover>
      </div>
      <div className="grid w-fit grid-cols-[auto_auto] items-center gap-2 sm:flex">
        <label htmlFor={`${id}-from`} className="text-sm text-muted-foreground">
          Desde
        </label>
        <DateInput
          id={`${id}-from`}
          label="Desde"
          value={from}
          max={to}
          onChange={(from) => onChange({ from, to })}
        />
        <label htmlFor={`${id}-to`} className="text-sm text-muted-foreground">
          Hasta
        </label>
        <DateInput
          id={`${id}-to`}
          label="Hasta"
          value={to}
          min={from}
          max={today}
          onChange={(to) => onChange({ from, to })}
        />
      </div>
      {problem === "reversed" && (
        <p className="text-sm text-destructive">
          La fecha "desde" tiene que ser anterior o igual a "hasta".
        </p>
      )}
      {problem === "tooLong" && (
        <p className="text-sm text-destructive">
          El período no puede superar los tres años.
        </p>
      )}
    </div>
  );
}

const MONTHS = [
  "Enero", "Febrero", "Marzo",
  "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre",
  "Octubre", "Noviembre", "Diciembre",
];

/** Mounted afresh on open, so browsing years never changes the report. */
function MonthGrid({ today, from, to, onChange }: ReportRangePickerProps) {
  const [year, setYear] = useState((from < today ? from : today).slice(0, 4));
  const previousYear = String(Number(year) - 1).padStart(4, "0");
  const nextYear = String(Number(year) + 1).padStart(4, "0");
  return (
    <>
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="icon-lg"
          className="pointer-coarse:portrait:size-11"
          aria-label="Año anterior"
          disabled={!isIsoDate(`${previousYear}-01-01`)}
          onClick={() => setYear(previousYear)}
        >
          <ChevronLeft />
        </Button>
        <PopoverTitle aria-live="polite">
          <span className="sr-only">Elegir mes de </span>
          {year}
        </PopoverTitle>
        <Button
          variant="ghost"
          size="icon-lg"
          className="pointer-coarse:portrait:size-11"
          aria-label="Año siguiente"
          disabled={year >= today.slice(0, 4)}
          onClick={() => setYear(nextYear)}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-4 gap-1 @3xs:grid-cols-3 @sm:grid-cols-4">
        {MONTHS.map((label, index) => {
          const month = `${year}-${String(index + 1).padStart(2, "0")}`;
          const range = reportMonthRange(month, today);
          const selected = range?.from === from && range.to === to;
          return (
            <PopoverClose
              key={label}
              render={
                <Button
                  size="lg"
                  className="pointer-coarse:portrait:h-11"
                  variant={selected ? "default" : "ghost"}
                />
              }
              aria-label={`${label} de ${year}`}
              aria-pressed={selected}
              disabled={!range}
              onClick={() => range && onChange(range)}
            >
              <span className="@3xs:hidden">{label.slice(0, 3)}</span>
              <span className="hidden @3xs:inline">{label}</span>
            </PopoverClose>
          );
        })}
      </div>
    </>
  );
}
