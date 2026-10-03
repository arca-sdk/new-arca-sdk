import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";
import { env } from "./env";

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
 * Global request middleware. `clerkMiddleware()` parses the session cookie and
 * publishes the auth state for the request, which is what makes `auth()`
 * (see src/server/auth.ts) work inside server functions and route loaders.
 */
export const startInstance = createStart(() => ({
  requestMiddleware: [
    noStoreMiddleware,
    csrfMiddleware,
    clerkMiddleware({
      authorizedParties: [
        "https://pos.sur.uno",
        "https://new-arca-sdk-pos-git-dev-alejandros-projects-4a0394d3.vercel.app",
        process.env.NODE_ENV === "development"
          ? `http://localhost:${devPort}`
          : "",
      ],
    }),
  ],
}));
