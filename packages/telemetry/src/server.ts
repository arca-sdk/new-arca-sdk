import * as Sentry from "@sentry/tanstackstart-react";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { connectSentry } from "./monitoring";

const enabled = Sentry.isInitialized();
if (enabled) connectSentry(Sentry.captureException);

// Wrap a copy: wrapFetchWithSentry replaces fetch on the supplied object.
export default enabled ? createServerEntry(Sentry.wrapFetchWithSentry({ ...handler })) : handler;
