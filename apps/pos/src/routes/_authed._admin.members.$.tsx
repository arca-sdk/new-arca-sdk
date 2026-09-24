import { OrganizationProfile } from "@clerk/tanstack-react-start";
import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Where the owner invites the cashiers of the business and removes them.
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
  return (
    <div className="flex justify-center">
      <OrganizationProfile path="/members" />
    </div>
  );
}
