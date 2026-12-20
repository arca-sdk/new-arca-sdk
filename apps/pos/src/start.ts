import { clerkAuthorizedParties } from "@arca-sdk/config/clerk";
import { userFacingErrorAdapter } from "@arca-sdk/telemetry/monitoring";
import {
  sentryGlobalFunctionMiddleware,
  sentryGlobalRequestMiddleware,
} from "@sentry/tanstackstart-react";
import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";
import { isPosHost } from "./lib/storefront-host";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

/**
 * Every rendered page (and every server route, `/version` included) is
 * built for the deploy that answers it and must not be kept by any cache:
 * a page served from a cache after a deploy is an old client talking to
 * new Convex functions, and a cashier who "refreshed" would still be on
 * it. Vercel's default for a function response is `max-age=0,
 * must-revalidate`, which a proxy or a browser may still satisfy from its
 * copy; `no-store` leaves no copy to satisfy it from. Server functions
 * keep their own headers. The hashed assets under `/assets` never pass
 * through here and stay immutable.
 */
const noStoreMiddleware = createMiddleware({ type: "request" }).server(
  async ({ next, handlerType }) => {
    const result = await next();
    if (
      handlerType === "router" &&
      !result.response.headers.has("cache-control")
    ) {
      result.response.headers.set("cache-control", "no-store");
    }
    return result;
  },
);

/**
 * Parses the session cookie and publishes the auth state for the request,
 * which is what makes `auth()` (see src/server/auth.ts) work inside server
 * functions and route loaders.
 */
const clerk = clerkMiddleware({
  authorizedParties: clerkAuthorizedParties({ port: 4001, defaultOrigin: "https://pos.sur.uno" }),
});

/**
 * Clerk, only where the POS is served. A store on its own domain has no
 * Clerk session (its buyers have no accounts) and Clerk only works on the
 * domains it is configured for: authenticating there could answer with a
 * redirect to Clerk instead of the store's page.
 */
const clerkOnPosHosts = createMiddleware({ type: "request" }).server((ctx) => {
  if (!isPosHost(new URL(ctx.request.url).hostname)) return ctx.next();
  return clerk.options.server!(ctx as Parameters<NonNullable<typeof clerk.options.server>>[0]);
});

/** Global request middleware, in order. */
export const startInstance = createStart(() => ({
  serializationAdapters: [userFacingErrorAdapter],
  functionMiddleware: [sentryGlobalFunctionMiddleware],
  requestMiddleware: [
    sentryGlobalRequestMiddleware,
    noStoreMiddleware,
    csrfMiddleware,
    clerkOnPosHosts,
  ],
}));
