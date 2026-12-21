import { clerkAuthorizedParties } from "@arca-sdk/config/clerk";
import { userFacingErrorAdapter } from "@arca-sdk/telemetry/monitoring";
import {
  sentryGlobalFunctionMiddleware,
  sentryGlobalRequestMiddleware,
} from "@sentry/tanstackstart-react";
import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import { createStart, createCsrfMiddleware } from "@tanstack/react-start";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

/**
 * Global request middleware. `clerkMiddleware()` parses the session cookie and
 * publishes the auth state for the request, which is what makes `auth()`
 * (see src/server/auth.ts) work inside server functions and route loaders.
 */
export const startInstance = createStart(() => ({
  serializationAdapters: [userFacingErrorAdapter],
  functionMiddleware: [sentryGlobalFunctionMiddleware],
  // Hydration also reads these options, but only the server has Clerk's trusted origins.
  requestMiddleware: import.meta.env.SSR
    ? [
        sentryGlobalRequestMiddleware,
        csrfMiddleware,
        clerkMiddleware({
          authorizedParties: clerkAuthorizedParties({ port: 4000 }),
        }),
      ]
    : [],
}));
