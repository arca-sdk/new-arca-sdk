import { useEffect, useRef, useState } from "react";
import {
  OrganizationList,
  useOrganizationList,
} from "@clerk/tanstack-react-start";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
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
      throw redirect({ to: "/" });
    }
  },
  component: SelectOrgPage,
});

/**
 * A staff member works for one restaurant, so whoever belongs to exactly one
 * is sent straight in: Clerk starts every session without an active
 * organization, and asking the waiter to pick the only option each shift
 * would be noise. Everyone else gets Clerk's list: someone new, to accept
 * the invitation of the cashier or to create their own restaurant; someone
 * who accepted invitations from several, to say which one.
 */
function SelectOrgPage() {
  const router = useRouter();
  const { isLoaded, setActive, userMemberships } = useOrganizationList({
    userMemberships: true,
  });
  const entering = useRef(false);
  // A failed automatic entry falls back to Clerk's list, where picking the
  // restaurant tries again.
  const [enterFailed, setEnterFailed] = useState(false);

  // `count` spans every page of memberships; `data` is only the first one.
  const membership =
    userMemberships?.count === 1 ? userMemberships.data?.[0] : undefined;
  const loading = !isLoaded || userMemberships.isLoading;

  useEffect(() => {
    if (!isLoaded || !membership || entering.current) return;
    entering.current = true;
    setActive({ organization: membership.organization.id })
      .then(() => router.navigate({ to: "/" }))
      .catch(() => setEnterFailed(true));
  }, [isLoaded, membership, setActive, router]);

  if (loading || (membership && !enterFailed)) {
    return (
      <p className="py-16 text-center text-sm text-muted-foreground">
        Abriendo tu restaurante…
      </p>
    );
  }

  return (
    <div className="flex flex-col items-center gap-6 py-8">
      <div className="max-w-md text-center">
        <h1 className="text-lg font-semibold">Elegí tu restaurante</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Aceptá la invitación del restaurante donde trabajás, o creá uno nuevo
          si sos el encargado. Quien lo crea es el cajero; quienes invita desde
          Equipo entran como mozos.
        </p>
        {enterFailed ? (
          <p className="mt-2 text-sm text-destructive">
            No se pudo abrir tu restaurante. Elegilo de la lista para
            intentarlo de nuevo.
          </p>
        ) : null}
      </div>
      <OrganizationList
        hidePersonal
        afterSelectOrganizationUrl="/"
        afterCreateOrganizationUrl="/"
      />
    </div>
  );
}
