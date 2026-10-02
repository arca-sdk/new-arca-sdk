import type { ReactNode } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { useToday } from "../lib/use-today.ts";
import { DayPicker } from "./day-picker.tsx";

/**
 * The Comprobantes page: its title, the day picker and, under them, what
 * `children` renders for the day shown. The day is the browser's, which
 * the server render does not have, so nothing day-dependent renders until
 * it is known.
 */
export function DayPage({
  description,
  date,
  onChange,
  children,
}: {
  description: string;
  /** The day in the URL; absent means today. */
  date: string | undefined;
  /** Called with the day to show, or undefined for today (the URL without a date). */
  onChange: (date: string | undefined) => void;
  children: (day: string) => ReactNode;
}) {
  const today = useToday();
  if (today === undefined) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }
  const day = date ?? today;
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Comprobantes</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <DayPicker
            day={day}
            today={today}
            onChange={(next) => onChange(next === today ? undefined : next)}
          />
        </CardContent>
      </Card>
      {children(day)}
    </div>
  );
}
