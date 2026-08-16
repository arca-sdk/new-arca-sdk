import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Pathless layout that gates the app: every route nested under it requires a
 * Clerk session *and* an active organization (the restaurant). The check runs
 * on the server so a signed-out visitor never gets an SSR render of the shell.
 */
export const Route = createFileRoute("/_authed")({
  beforeLoad: async () => {
    const { userId, orgId, role } = await getAuthState();
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    if (!orgId || !role) {
      throw redirect({ to: "/select-org" });
    }
    return { userId, orgId, role };
  },
});
