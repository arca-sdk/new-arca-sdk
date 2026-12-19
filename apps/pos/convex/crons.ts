import { HEALTH_CHECK_MINUTES } from "@arca-sdk/telemetry/convex";
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

/** Unpaid online orders expire, and stale rate-limit counters go (see storeServer). */
crons.interval(
  "expire unpaid store orders",
  { hours: 1 },
  internal.storeServer.expireOrders,
  {},
);

// 09:00 UTC is 06:00 in Argentina: before any shop opens, so a subscription
// whose notification got lost is corrected before the register needs it.
crons.daily(
  "sync subscriptions with Rebill",
  { hourUTC: 9, minuteUTC: 0 },
  internal.billing.syncAll,
  {},
);

crons.interval(
  "check invoice health",
  { minutes: HEALTH_CHECK_MINUTES },
  internal.monitoring.checkHealth,
  {},
);

export default crons;
