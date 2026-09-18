import { useEffect, useState } from "react";
import { localDayRange, toIsoDate } from "@arca-sdk/core/format";

/**
 * The register's current local day, or undefined until the browser has
 * resolved it. Pages render server-side too, and the server's calendar day
 * is not the register's (a Vercel function runs in UTC, three hours ahead
 * of Argentina), so the day is only ever taken from the client, after
 * hydration: until then a page shows a loading state instead of a day the
 * server guessed. Refreshed at local midnight and whenever the tab comes
 * back into focus, so a POS left open overnight steps onto the new day
 * without a reload.
 */
export function useToday(): string | undefined {
  const [today, setToday] = useState<string | undefined>();
  useEffect(() => {
    const refresh = () => setToday(toIsoDate(Date.now()));
    // One clock reading for the day stored and the midnight waited for, so
    // an effect that runs exactly at midnight never keeps yesterday until
    // the following midnight.
    const now = Date.now();
    setToday(toIsoDate(now));
    const { to: nextMidnight } = localDayRange(toIsoDate(now));
    const timer = setTimeout(refresh, Math.max(nextMidnight - now, 0) + 1000);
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
