import { useAuth } from "@clerk/tanstack-react-start";
import { StaffSession } from "@arca-sdk/ui/components/staff-session";
import { navigationSession } from "@arca-sdk/ui/lib/route-session";
import { useConvexAuth } from "convex/react";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/access";

/**
 * Pathless layout that gates the app: every route nested under it requires a
 * Clerk session. The check runs on the server (via `getAuthState`) so a signed
 * out visitor never gets an SSR render of the app shell.
 */
export const Route = createFileRoute("/_authed")({
  headers: () => ({ "Cache-Control": "private, no-store" }),
  beforeLoad: async ({ context }) => {
    const session = navigationSession(context.queryClient) ?? (await getAuthState());
    const { userId } = session;
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    return { session, userId };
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
