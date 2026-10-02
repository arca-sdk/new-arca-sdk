import { useId } from "react";
import { Button } from "@arca-sdk/ui/components/button";
import { Input } from "@arca-sdk/ui/components/input";
import { isIsoDate } from "@arca-sdk/core/format";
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
        <Input
          id={`${id}-from`}
          type="date"
          className="w-auto"
          value={from}
          max={to}
          onChange={(event) => {
            if (isIsoDate(event.target.value)) onChange({ from: event.target.value, to });
          }}
        />
        <label htmlFor={`${id}-to`} className="text-sm text-muted-foreground">
          Hasta
        </label>
        <Input
          id={`${id}-to`}
          type="date"
          className="w-auto"
          value={to}
          min={from}
          max={today}
          onChange={(event) => {
            if (isIsoDate(event.target.value)) onChange({ from, to: event.target.value });
          }}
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
