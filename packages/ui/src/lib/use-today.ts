import { useEffect, useState } from "react";
import { localDayRange, toIsoDate } from "./day.ts";

/**
 * The viewer's current local day. Resolved on the client — the server's
 * day may differ from the operator's — and refreshed at local midnight and
 * whenever the tab comes back into focus, so a screen left open overnight
 * can still step onto the new day without a reload.
 */
export function useToday(): string {
  const [today, setToday] = useState(() => toIsoDate(Date.now()));
  useEffect(() => {
    const refresh = () => setToday(toIsoDate(Date.now()));
    const { to: nextMidnight } = localDayRange(today);
    const timer = setTimeout(
      refresh,
      Math.max(nextMidnight - Date.now(), 0) + 1000,
    );
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [today]);
  return today;
}
