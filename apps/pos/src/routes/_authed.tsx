import { useAuth } from "@clerk/tanstack-react-start";
import { StaffSession } from "@arca-sdk/ui/components/staff-session";
import { navigationSession } from "@arca-sdk/ui/lib/route-session";
import { useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { useConvexMutation } from "@convex-dev/react-query";
import { Authenticated, useConvexAuth } from "convex/react";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { api } from "../../convex/_generated/api";
import { requestErrorMessage } from "#/lib/connection.ts";
import { useSubscription } from "#/lib/use-subscription.ts";
import { getAuthState } from "#/server/access";

/**
 * Pathless layout that gates the app: every route nested under it requires a
 * Clerk session with an active business. The check runs on the server (via
 * `getAuthState`) so a signed out visitor never gets an SSR render of the app
 * shell, and a session without a business goes to pick one instead of
 * rendering pages whose every query would fail.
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
      throw redirect({ to: "/business" });
    }
    return { session, userId, orgId, isAdmin: orgRole === "org:admin" };
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  const { queryClient, session, orgId } = Route.useRouteContext();
  const clerk = useAuth();
  const convex = useConvexAuth();
  return (
    <StaffSession
      client={queryClient}
      expected={session}
      clerk={clerk}
      convex={convex}
    >
      <Authenticated>
        <TrialStart key={orgId} />
      </Authenticated>
      <Outlet />
    </StaffSession>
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
  // Convex creates the row only if absent. Retrying never resets a trial.
  const { mutate, error } = useMutation({ mutationFn: () => start({}), retry: 2 });
  const missing = data?.state === null;
  useEffect(() => {
    if (missing) mutate();
  }, [missing, mutate]);
  if (!missing) return null;
  return (
    <div className="mx-auto max-w-4xl p-4 print:hidden">
      {error ? (
        <QueryError
          message="No se pudo iniciar la prueba gratis"
          error={error}
          describe={requestErrorMessage}
          onRetry={() => mutate()}
        />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Iniciando la prueba gratis…
        </p>
      )}
    </div>
  );
}
