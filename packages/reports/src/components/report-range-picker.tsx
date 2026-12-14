import { useId } from "react";
import { Button } from "@arca-sdk/ui/components/button";
import { DateInput } from "./date-input.tsx";
import {
  reportPresets,
  reportRangeProblem,
  type ReportRange,
} from "../lib/periods.ts";

/**
 * Picks a report's period: the presets, the two dates by hand, and why the
 * range can't be shown when it can't (see reportRangeProblem).
 */
export function ReportRangePicker({
  today,
  from,
  to,
  onChange,
}: {
  today: string;
  from: string;
  to: string;
  onChange: (range: ReportRange) => void;
}) {
  const id = useId();
  const problem = reportRangeProblem(from, to);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1">
        {reportPresets(today).map((preset) => (
          <Button
            key={preset.label}
            size="sm"
            variant={
              preset.from === from && preset.to === to ? "default" : "outline"
            }
            onClick={() => onChange({ from: preset.from, to: preset.to })}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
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
