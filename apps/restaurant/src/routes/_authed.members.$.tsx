import { OrganizationProfile } from "@clerk/tanstack-react-start";
import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Where the cashier invites the waiters of the restaurant and removes them.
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
  return (
    <div className="flex justify-center">
      <OrganizationProfile path="/members" />
    </div>
  );
}
