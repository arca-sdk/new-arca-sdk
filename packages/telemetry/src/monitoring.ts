import type * as Sentry from "@sentry/tanstackstart-react";
import { createSerializationAdapter, isNotFound, isRedirect } from "@tanstack/react-router";
import { ConvexError } from "convex/values";
import type { App } from "./app";
import { redactDeep, redactPrivate } from "./privacy";

/** An expected rejection that a server function can show to the caller. */
export class UserFacingError extends Error {
  override name = "UserFacingError";
}

// Start's default error serializer loses the subclass. Preserve only its
// message and type, leaving stacks, causes and all other errors alone.
export const userFacingErrorAdapter = createSerializationAdapter({
  key: "arca/UserFacingError",
  test: (value): value is UserFacingError => value instanceof UserFacingError,
  toSerializable: (error) => error.message,
  fromSerializable: (message: string) => new UserFacingError(message),
});

function isExpected(error: unknown) {
  return (
    isRedirect(error) ||
    isNotFound(error) ||
    error instanceof ConvexError ||
    (error instanceof Error &&
      (error.name === "UserFacingError" ||
        error.name === "UnconfirmedRequestError" ||
        error.name === "TimeoutError" ||
        error.name === "AbortError"))
  );
}

export function sentryOptions(app: App) {
  return {
    initialScope: { tags: { app } },
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    beforeSend(event, hint) {
      if (isExpected(hint.originalException)) return null;
      // Keep Sentry's event, trace and debug IDs intact for source maps.
      delete event.request;
      delete event.user;
      delete event.extra;
      if (event.message) event.message = redactPrivate(event.message);
      if (event.transaction) event.transaction = redactPrivate(event.transaction);
      if (event.exception) event.exception = redactDeep(event.exception);
      if (event.breadcrumbs) event.breadcrumbs = redactDeep(event.breadcrumbs);
      if (event.contexts) {
        const { trace, ...contexts } = event.contexts;
        event.contexts = { ...redactDeep(contexts), trace };
      }
      return event;
    },
    beforeBreadcrumb(crumb) {
      // Console arguments and DOM text can include customer and invoice data.
      if (crumb.category === "console" || crumb.category?.startsWith("ui.")) return null;
      return redactDeep(crumb);
    },
  } satisfies Sentry.BrowserOptions;
}

type Capture = typeof Sentry.captureException;
let capture: Capture | undefined;
let waiting: Parameters<Capture>[] | undefined;

/** Also used for React Query failures that a page handles without throwing. */
export function reportUnexpected(error: unknown, componentStack?: string | null) {
  if (isExpected(error)) return;
  const context = componentStack ? { contexts: { react: { componentStack } } } : undefined;
  if (capture) capture(error, context);
  else if (waiting && waiting.length < 10) waiting.push([error, context]);
}

/** The server connects at startup. The browser connects after the idle import. */
export function connectSentry(send?: Capture) {
  capture = send;
  for (const args of waiting ?? []) send?.(...args);
  waiting = undefined;
}

export function holdEarlyErrors() {
  waiting = [];
  const onError = (event: ErrorEvent) => reportUnexpected(event.error ?? event.message);
  const onRejection = (event: PromiseRejectionEvent) => reportUnexpected(event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return (send?: Capture) => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    connectSentry(send);
  };
}
