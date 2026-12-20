import { HEALTH_CHECK_MINUTES } from "@arca-sdk/telemetry/convex";
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "check invoice health",
  { minutes: HEALTH_CHECK_MINUTES },
  internal.monitoring.checkHealth,
  {},
);

export default crons;
