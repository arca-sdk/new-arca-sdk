import { useEffect } from "react";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useSubscription } from "#/lib/use-subscription.ts";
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
  component: AuthedLayout,
});

function AuthedLayout() {
  return (
    <>
      <Authenticated>
        <TrialStart />
      </Authenticated>
      <Outlet />
    </>
  );
}

/**
 * Starts the free trial of a business the first time one of its users gets
 * in. Convex never hears about a business being created (Clerk owns that),
 * so its first visit is the earliest moment there is.
 */
function TrialStart() {
  const { data } = useSubscription();
  const start = useConvexMutation(api.billing.start);
  const missing = data !== undefined && data.state === null;
  useEffect(() => {
    if (missing) void start({});
  }, [missing, start]);
  return null;
}
