import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Pathless layout that gates the app: every route nested under it requires a
 * Clerk session with an active business. The check runs on the server (via
 * `getAuthState`) so a signed out visitor never gets an SSR render of the app
 * shell, and a session without a business goes to pick one instead of
 * rendering pages whose every query would fail.
 */
export const Route = createFileRoute("/_authed")({
  beforeLoad: async () => {
    const { userId, orgId, isAdmin } = await getAuthState();
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    if (!orgId) {
      throw redirect({ to: "/business" });
    }
    return { userId, orgId, isAdmin };
  },
});
