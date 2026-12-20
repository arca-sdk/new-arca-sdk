import { init } from "@sentry/tanstackstart-react";
import type { App } from "./app";
import { sentryOptions } from "./monitoring";

/** Sentry's Vite plugin runs this once at Nitro startup. */
export function initServer(app: App) {
  const dsn = process.env.SENTRY_DSN || process.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  init({
    ...sentryOptions(app),
    dsn,
    environment: process.env.VERCEL_ENV ?? "production",
  });
}
