import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Pathless layout that gates the app: every route nested under it requires a
 * Clerk session. The check runs on the server (via `getAuthState`) so a signed
 * out visitor never gets an SSR render of the app shell.
 */
export const Route = createFileRoute("/_authed")({
  beforeLoad: async () => {
    const { userId } = await getAuthState();
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    return { userId };
  },
});
