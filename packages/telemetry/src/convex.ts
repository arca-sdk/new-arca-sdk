import { ConvexError } from "convex/values";
import type { App } from "./app";

/** Convex exposes deployment variables without Node's types. */
declare const process: { env: Record<string, string | undefined> };

export const HEALTH_CHECK_MINUTES = 15;

/** Convex actions have fetch but no Node SDK. Send a single Sentry envelope
 * with a short timeout so a reporting failure cannot derail a webhook. */
async function send(type: "event" | "check_in", data: Record<string, unknown>) {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    const url = new URL(dsn);
    const project = url.pathname.match(/^(.*)\/(\d+)\/?$/);
    if (!project || !url.username || !/^https?:$/.test(url.protocol)) throw new Error();
    const endpoint = `${url.origin}${project[1]}/api/${project[2]}/envelope/`;
    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${url.username}`,
      },
      body: [
        JSON.stringify({ dsn, event_id: data.event_id, sent_at: new Date().toISOString() }),
        JSON.stringify({ type }),
        JSON.stringify({ ...data, environment: process.env.SENTRY_ENVIRONMENT || "production" }),
      ].join("\n"),
    });
    if (!response.ok) console.warn("Sentry rejected a Convex report", response.status);
  } catch {
    console.warn("Could not send a Convex report to Sentry");
  } finally {
    clearTimeout(timeout);
  }
}

/** Use fixed operation names. Rebill errors can contain parts of the response
 * and invoice arguments can contain taxpayer information. */
export function reportFailure(app: App, operation: string) {
  console.error(`[${app}] ${operation} failed`);
  return send("event", {
    event_id: crypto.randomUUID().replaceAll("-", ""),
    timestamp: Date.now() / 1000,
    platform: "javascript",
    logger: "convex",
    level: "error",
    message: { formatted: `${operation} failed` },
    tags: { app, runtime: "convex", function: operation },
    fingerprint: [app, operation],
  });
}

/** Local marker for normal rejections. Keep the standard Error name and
 * Convex's existing client-visible error format. */
export class ExpectedActionError extends Error {}

export function reportingErrors<Args extends unknown[], Result>(
  app: App,
  operation: string,
  handler: (...args: Args) => Promise<Result>,
) {
  return async (...args: Args): Promise<Result> => {
    try {
      return await handler(...args);
    } catch (error) {
      if (!(error instanceof ConvexError) && !(error instanceof ExpectedActionError)) {
        await reportFailure(app, operation);
      }
      throw error;
    }
  };
}

/** The check-in measures whether the job ran. Unresolved work is a separate
 * issue, so a missed run and a stuck invoice are distinguishable. */
export async function checkHealth(
  app: App,
  unresolved: () => Promise<("pending" | "ambiguous")[]>,
) {
  const started = Date.now();
  let status = "error";
  try {
    for (const state of await unresolved()) {
      await reportFailure(app, `invoices.resolve (${state})`);
    }
    status = "ok";
  } finally {
    await send("check_in", {
      check_in_id: crypto.randomUUID().replaceAll("-", ""),
      monitor_slug: `arca-${app}-convex-health`,
      status,
      duration: (Date.now() - started) / 1000,
      monitor_config: {
        schedule: { type: "interval", value: HEALTH_CHECK_MINUTES, unit: "minute" },
        checkin_margin: 5,
        max_runtime: 5,
      },
    });
  }
}
