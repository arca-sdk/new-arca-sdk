import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { useConvexAuth } from "convex/react";
import { api } from "../../convex/_generated/api";
import { subscriptionAccess, type SubscriptionAccess } from "./subscription.ts";

/**
 * The clock the access is judged against, undefined until the browser has
 * one: pages render on the server too, and a trial must not look expired (or
 * alive) because of where the server is. Ticks every minute, so a page left
 * open notices the day the trial ends without a reload.
 */
function useNow(): number | undefined {
  const [now, setNow] = useState<number | undefined>();
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The subscription of the business and what it lets it do right now.
 * `access` is undefined while loading, and also for a business whose trial
 * has not been started yet (the `_authed` layout starts it): both are "let
 * in", never "blocked".
 */
export function useSubscription() {
  // Skipped until Convex has the Clerk token: the layout that walls off an
  // unpaid business renders before that, and the query would fail as a
  // stranger's.
  const { isAuthenticated } = useConvexAuth();
  const { data, error, refetch } = useQuery(
    convexQuery(api.billing.status, isAuthenticated ? {} : "skip"),
  );
  const now = useNow();
  const access: SubscriptionAccess | undefined =
    data?.state && now !== undefined ? subscriptionAccess(data.state, now) : undefined;
  return { data, access, now, error, refetch };
}

/** Whole days from `now` until `until`, never negative: "quedan 3 días". */
export function daysUntil(until: number, now: number): number {
  return Math.max(Math.ceil((until - now) / (24 * 60 * 60 * 1000)), 0);
}
