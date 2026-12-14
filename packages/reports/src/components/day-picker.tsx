import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import { shiftIsoDate } from "@arca-sdk/core/format";
import { DateInput } from "./date-input.tsx";

/**
 * Steps through days up to `today`: the previous and next day, a date
 * field and a jump back to today. The Comprobantes page shows one day at a
 * time with it.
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
      <DateInput
        label="Día"
        value={day}
        max={today}
        onChange={(next) => {
          if (next <= today) onChange(next);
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
