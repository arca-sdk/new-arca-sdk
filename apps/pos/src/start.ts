import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";
import { api } from "../convex/_generated/api";
import { isPosHost, storePageOnPos } from "./lib/storefront-host";
import { createAnonymousConvexClient } from "./server/convex";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

/**
 * Port the dev server listens on. `@arca-sdk/config/vite` exports it as
 * `PORT` (a worktree's .env.local overrides the default), and Clerk must
 * trust that exact localhost origin or it rejects every request.
 */
const devPort = process.env.PORT ?? "4001";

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
 * Sends a store page on pos.sur.uno to the store's own domain, once it has
 * one, so the store has a single address (for buyers and search engines).
 * Only on the production hosts: local development and previews keep
 * serving /store/<slug> as they are.
 */
const storefrontCanonicalMiddleware = createMiddleware({ type: "request" }).server(
  async ({ request, next, handlerType }) => {
    if (handlerType !== "router" || request.method !== "GET") return next();
    const page = storePageOnPos(new URL(request.url));
    if (!page) return next();
    // A failed lookup serves the page where it is rather than failing it.
    const store = await createAnonymousConvexClient()
      .query(api.storefront.store, { slug: page.slug })
      .catch(() => null);
    if (!store?.domain) return next();
    throw new Response(null, {
      status: 308,
      headers: { location: `https://${store.domain}${page.domainPath}` },
    });
  },
);

/**
 * Parses the session cookie and publishes the auth state for the request,
 * which is what makes `auth()` (see src/server/auth.ts) work inside server
 * functions and route loaders.
 */
const clerk = clerkMiddleware({
  authorizedParties: [
    "https://pos.sur.uno",
    "https://new-arca-sdk-pos-git-dev-alejandros-projects-4a0394d3.vercel.app",
    process.env.NODE_ENV === "development" ? `http://localhost:${devPort}` : "",
  ],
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
  requestMiddleware: [
    noStoreMiddleware,
    csrfMiddleware,
    storefrontCanonicalMiddleware,
    clerkOnPosHosts,
  ],
}));
