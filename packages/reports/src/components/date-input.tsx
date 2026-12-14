import { useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import { formatIsoDate, isIsoDate } from "@arca-sdk/core/format";
import { Button } from "@arca-sdk/ui/components/button";
import { Input } from "@arca-sdk/ui/components/input";
import { parseDateInput } from "../lib/date-input.ts";

/** Native date fields follow the device locale. Use one only for the calendar. */
export function DateInput({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id?: string;
  label: string;
  value: string;
  min?: string;
  max: string;
  onChange: (date: string) => void;
}) {
  const calendar = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string>();
  return (
    <div className="relative flex w-40 items-center gap-1">
      <Input
        id={id}
        aria-label={label}
        placeholder="dd/mm/aaaa"
        inputMode="numeric"
        value={draft ?? formatIsoDate(value)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft === undefined) return;
          const date = parseDateInput(draft);
          // Typed ranges can be reversed so Informes can explain the error.
          if (date && date !== value) onChange(date);
          setDraft(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setDraft(undefined);
        }}
      />
      <input
        ref={calendar}
        type="date"
        aria-label={`Calendario de ${label}`}
        tabIndex={-1}
        className="pointer-events-none absolute inset-0 size-full opacity-0"
        value={value}
        min={min}
        max={max}
        onChange={(event) => {
          const date = event.target.value;
          if (isIsoDate(date) && event.target.validity.valid) onChange(date);
        }}
      />
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Abrir calendario de ${label}`}
        onClick={() => {
          const input = calendar.current;
          if (!input) return;
          // iOS Safari opens native pickers on focus even when showPicker is a no-op.
          input.focus({ preventScroll: true });
          if (input.showPicker) input.showPicker();
          else input.click();
        }}
      >
        <CalendarDays />
      </Button>
    </div>
  );
}
