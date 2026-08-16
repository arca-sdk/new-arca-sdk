import { OrganizationList } from "@clerk/tanstack-react-start";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Every staff member works inside an organization (the restaurant): the
 * cashier/owner creates it here and invites the waiters from the Clerk org
 * management UI; waiters just pick it. Reached from _authed when the session
 * has no active org.
 */
export const Route = createFileRoute("/select-org")({
  beforeLoad: async () => {
    const { userId, orgId } = await getAuthState();
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    if (orgId) {
      throw redirect({ to: "/" });
    }
  },
  component: SelectOrgPage,
});

function SelectOrgPage() {
  return (
    <div className="flex flex-col items-center gap-6 py-8">
      <div className="max-w-md text-center">
        <h1 className="text-lg font-semibold">Elegí tu restaurante</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Seleccioná el restaurante donde trabajás, o creá uno nuevo si sos el
          encargado. El rol dentro de la organización define los permisos:
          administrador = cajero, miembro = mozo.
        </p>
      </div>
      <OrganizationList
        hidePersonal
        afterSelectOrganizationUrl="/"
        afterCreateOrganizationUrl="/"
      />
    </div>
  );
}
