import { checkHealth as runHealthCheck, HEALTH_CHECK_MINUTES } from "@arca-sdk/telemetry/convex";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";

/** One indexed read per state. Never return the invoice, retry a request, or
 * keep alerting on abandoned attempts beyond the first day. */
export const unresolvedInvoices = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const unresolved: ("pending" | "ambiguous")[] = [];
    for (const status of ["pending", "ambiguous"] as const) {
      const row = await ctx.db
        .query("invoiceOperations")
        .withIndex("by_status_claimedAt", (q) =>
          q
            .eq("status", status)
            .gte("claimedAt", now - 86_400_000)
            .lt("claimedAt", now - HEALTH_CHECK_MINUTES * 60_000),
        )
        .first();
      if (row) unresolved.push(status);
    }
    return unresolved;
  },
});

export const checkHealth = internalAction({
  args: {},
  handler: (ctx): Promise<void> =>
    runHealthCheck("restaurant", () => ctx.runQuery(internal.monitoring.unresolvedInvoices, {})),
});
