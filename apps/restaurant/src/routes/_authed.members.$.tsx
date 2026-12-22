import { Team } from "@arca-sdk/members/team";
import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Where the cashier adds the waiters of the restaurant and removes them.
 * Catch-all so Clerk can own its sub-paths (`/members/organization-members`,
 * …) with path-based routing.
 */
export const Route = createFileRoute("/_authed/members/$")({
  beforeLoad: ({ context }) => {
    if (context.role !== "cashier") {
      throw redirect({ to: "/" });
    }
  },
  component: MembersPage,
});

function MembersPage() {
  const { orgId } = Route.useRouteContext();
  return <Team key={orgId} orgId={orgId} pickerUrl="/select-org" />;
}
