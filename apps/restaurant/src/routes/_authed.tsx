import { useAuth } from "@clerk/tanstack-react-start";
import { StaffSession } from "@arca-sdk/ui/components/staff-session";
import { navigationSession } from "@arca-sdk/ui/lib/route-session";
import { useConvexAuth } from "convex/react";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Pathless layout that gates the app: every route nested under it requires a
 * Clerk session *and* an active organization (the restaurant). The check runs
 * on the server so a signed-out visitor never gets an SSR render of the shell.
 */
export const Route = createFileRoute("/_authed")({
  headers: () => ({ "Cache-Control": "private, no-store" }),
  beforeLoad: async ({ context }) => {
    const session = navigationSession(context.queryClient) ?? (await getAuthState());
    const { userId, orgId, orgRole } = session;
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    if (!orgId) {
      throw redirect({ to: "/select-org" });
    }
    const role = orgRole === "org:admin" ? "cashier" : "waiter";
    return { session, userId, orgId, role } as const;
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  const { queryClient, session } = Route.useRouteContext();
  const clerk = useAuth();
  const convex = useConvexAuth();
  return (
    <StaffSession
      client={queryClient}
      expected={session}
      clerk={clerk}
      convex={convex}
    >
      <Outlet />
    </StaffSession>
  );
}
