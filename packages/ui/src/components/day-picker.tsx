import { ChevronLeft, ChevronRight } from "lucide-react";
import { isIsoDate, shiftIsoDate } from "@arca-sdk/core/format";
import { Button } from "./button.tsx";
import { Input } from "./input.tsx";

/**
 * Steps through calendar days up to (and never past) `today`: previous /
 * next arrows, a native date field and a shortcut back to today. Days are
 * `YYYY-MM-DD` strings; the caller owns the selected one.
 */
export function DayPicker({
  day,
  today,
  onChange,
}: {
  day: string;
  today: string;
  onChange: (day: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="icon"
        aria-label="Día anterior"
        onClick={() => onChange(shiftIsoDate(day, -1))}
      >
        <ChevronLeft />
      </Button>
      <Input
        type="date"
        aria-label="Día"
        className="w-auto"
        value={day}
        max={today}
        onChange={(event) => {
          // `max` only flags a typed future date as invalid; the change event
          // still fires, so the guard keeps such a day out of the URL.
          const value = event.target.value;
          if (isIsoDate(value) && value <= today) onChange(value);
        }}
      />
      <Button
        variant="outline"
        size="icon"
        aria-label="Día siguiente"
        disabled={day >= today}
        onClick={() => onChange(shiftIsoDate(day, 1))}
      >
        <ChevronRight />
      </Button>
      <Button
        variant="outline"
        disabled={day === today}
        onClick={() => onChange(today)}
      >
        Hoy
      </Button>
    </div>
  );
}
