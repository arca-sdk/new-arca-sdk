import { defineTestApp } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import * as monitoring from "../../convex/monitoring";
import schema from "../../convex/schema";

const { createTest, internal } = defineTestApp({ schema }).defineModules({ monitoring });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("reports unresolved states once each without sending any invoice details", async () => {
  const t = createTest();
  const send = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok"));
  vi.stubGlobal("fetch", send);
  vi.stubEnv("SENTRY_DSN", "https://public@example.org/sentry/42");
  vi.stubEnv("SENTRY_ENVIRONMENT", "preview");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const now = Date.now();
  await t.run(async (ctx) => {
    for (const [status, minutes] of [
      ["pending", 5],
      ["recorded", 30],
      ["ambiguous", 1500],
    ] as const) {
      await ctx.db.insert("invoiceOperations", {
        status,
        claimedAt: now - minutes * 60_000,
        orgId: "private",
        operationId: "secret",
      });
    }
  });
  await t.action(internal.monitoring.checkHealth, {});
  expect(send).toHaveBeenCalledOnce();
  await t.run(async (ctx) => {
    for (const status of ["pending", "ambiguous", "pending"] as const) {
      await ctx.db.insert("invoiceOperations", {
        status,
        claimedAt: now - 3_600_000,
        orgId: "private",
        operationId: "secret",
      });
    }
  });
  await t.action(internal.monitoring.checkHealth, {});
  const envelopes = send.mock.calls.map(([url, request]) => {
    expect(url).toBe("https://example.org/sentry/api/42/envelope/");
    expect(request.body).not.toMatch(/private|secret/);
    const [, type, body] = String(request.body).split("\n");
    return { ...JSON.parse(type), ...JSON.parse(body) };
  });
  expect(envelopes).toMatchObject([
    { type: "check_in", status: "ok", environment: "preview" },
    { type: "event", tags: { app: "pos", function: "invoices.resolve (pending)" } },
    { type: "event", tags: { app: "pos", function: "invoices.resolve (ambiguous)" } },
    { type: "check_in", status: "ok", monitor_slug: "arca-pos-convex-health" },
  ]);
});
