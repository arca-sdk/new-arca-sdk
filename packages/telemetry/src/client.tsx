import { StartClient } from "@tanstack/react-start/client";
import { StrictMode, startTransition, type ErrorInfo } from "react";
import { hydrateRoot } from "react-dom/client";
import type { App } from "./app";
import { whenIdle } from "./idle";
import { holdEarlyErrors, reportUnexpected } from "./monitoring";

function onRenderError(error: unknown, info: ErrorInfo) {
  console.error(error);
  reportUnexpected(error, info.componentStack);
}

export function hydrateApp(app: App) {
  if (import.meta.env.VITE_SENTRY_DSN) {
    const connect = holdEarlyErrors();
    whenIdle(() => {
      void import("./instrument-client")
        .then(({ initBrowser }) => initBrowser(app))
        .then(connect, () => connect());
    });
  }

  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <StartClient />
      </StrictMode>,
      import.meta.env.VITE_SENTRY_DSN
        ? {
            onCaughtError: onRenderError,
            onUncaughtError: onRenderError,
            onRecoverableError: onRenderError,
          }
        : undefined,
    );
  });
}
