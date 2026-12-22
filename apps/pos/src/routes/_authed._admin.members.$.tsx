import { Team } from "@arca-sdk/members/team";
import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Where the owner adds the cashiers of the business and removes them.
 * Catch-all so Clerk can own its sub-paths (`/members/organization-members`,
 * …) with path-based routing.
 */
export const Route = createFileRoute("/_authed/_admin/members/$")({
  beforeLoad: ({ context }) => {
    if (!context.isAdmin) {
      throw redirect({ to: "/" });
    }
  },
  component: MembersPage,
});

function MembersPage() {
  const { orgId } = Route.useRouteContext();
  return <Team key={orgId} orgId={orgId} pickerUrl="/business" />;
}
