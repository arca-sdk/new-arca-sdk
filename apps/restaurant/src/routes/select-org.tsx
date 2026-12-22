import { OrganizationPicker } from "@arca-sdk/members/organization-picker";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Where a signed-in staff member without an active restaurant lands. Every
 * row in Convex belongs to a restaurant (a Clerk organization), so nothing
 * else in the app can load until the session names one.
 */
export const Route = createFileRoute("/select-org")({
  beforeLoad: async () => {
    const { userId, orgId } = await getAuthState();
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    if (orgId) {
      // Switching organizations must also reset cached settings and Convex data.
      throw redirect({ href: "/", reloadDocument: true });
    }
  },
  component: () => <OrganizationPicker kind="restaurante" />,
});
