import { useEffect, useRef, useState } from "react";
import { OrganizationList, useOrganizationList } from "@clerk/tanstack-react-start";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { getAuthState } from "#/server/functions";

/**
 * Where a signed-in user without an active business lands. Every row in
 * Convex belongs to a business (a Clerk organization), so nothing else in the
 * app can load until the session names one.
 */
export const Route = createFileRoute("/business")({
  beforeLoad: async () => {
    const { userId, orgId } = await getAuthState();
    if (!userId) {
      throw redirect({ href: "/sign-in" });
    }
    if (orgId) {
      throw redirect({ to: "/" });
    }
  },
  component: BusinessPage,
});

/**
 * A user works for one business, so whoever belongs to exactly one is sent
 * straight in: Clerk starts every session without an active organization,
 * and asking the cashier to pick the only option each morning would be
 * noise. Everyone else gets Clerk's list: someone new, to accept the
 * invitation of their employer or to create their own business; someone who
 * accepted invitations from several (Clerk only limits the businesses a user
 * creates), to say which one, because a guess would ring sales up under the
 * wrong CUIT.
 */
function BusinessPage() {
  const router = useRouter();
  const { isLoaded, setActive, userMemberships } = useOrganizationList({
    userMemberships: true,
  });
  const entering = useRef(false);
  // A failed automatic entry falls back to Clerk's list, where picking the
  // business tries again.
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
        Abriendo tu negocio…
      </p>
    );
  }

  return (
    <div className="flex flex-col items-center gap-6 py-8">
      {enterFailed ? (
        <p className="text-sm text-destructive">
          No se pudo abrir tu negocio. Elegilo de la lista para intentarlo de
          nuevo.
        </p>
      ) : null}
      <OrganizationList
        hidePersonal
        afterSelectOrganizationUrl="/"
        afterCreateOrganizationUrl="/"
      />
    </div>
  );
}
