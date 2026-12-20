import { captureException, init } from "@sentry/tanstackstart-react";
import { APP_VERSION } from "@arca-sdk/ui/lib/app-update";
import type { App } from "./app";
import { sentryOptions } from "./monitoring";

export function initBrowser(app: App) {
  init({
    ...sentryOptions(app),
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT,
    release: APP_VERSION,
  });
  return captureException;
}
