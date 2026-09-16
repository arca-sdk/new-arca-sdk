import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import { createStart, createCsrfMiddleware } from "@tanstack/react-start";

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
 * Global request middleware. `clerkMiddleware()` parses the session cookie and
 * publishes the auth state for the request, which is what makes `auth()`
 * (see src/server/auth.ts) work inside server functions and route loaders.
 */
export const startInstance = createStart(() => ({
  requestMiddleware: [
    csrfMiddleware,
    clerkMiddleware({
      authorizedParties: ["https://pos.sur.uno", `http://localhost:${devPort}`],
    }),
  ],
}));
