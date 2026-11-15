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

export default crons;
