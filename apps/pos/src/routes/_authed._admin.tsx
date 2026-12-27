import { Outlet, createFileRoute } from "@tanstack/react-router";
import { UserButton } from "@clerk/tanstack-react-start";
import { Authenticated } from "convex/react";
import { OrganizationSwitcher } from "@arca-sdk/members/organization-switcher";
import { UpdateBanner } from "@arca-sdk/ui/components/update-banner";
import { APP_VERSION } from "@arca-sdk/ui/lib/app-update";
import { ConnectionBanner } from "#/components/connection-banner.tsx";
import { PosHeader } from "#/components/pos-header.tsx";
import { SubscriptionBanner } from "#/components/subscription-banner.tsx";

/** Shared layout for staff pages outside the customer-facing register. */
export const Route = createFileRoute("/_authed/_admin")({
  component: AdminShell,
});

function AdminShell() {
  return (
    <div className="flex min-h-dvh flex-col print:min-h-0">
      <PosHeader>
        <OrganizationSwitcher pickerUrl="/business" />
        <UserButton />
      </PosHeader>
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-4 py-8 print:max-w-none print:p-0">
        <UpdateBanner className="print:hidden" />
        <ConnectionBanner className="print:hidden" />
        <Authenticated>
          <SubscriptionBanner className="print:hidden" />
        </Authenticated>
        <Outlet />
      </main>
      <footer className="mx-auto flex w-full max-w-4xl justify-between gap-4 border-t p-4 text-xs text-muted-foreground print:hidden">
        <span>Facturación electrónica · WSFEv1 · ARCA</span>
        <span title="Versión de la caja">{APP_VERSION}</span>
      </footer>
    </div>
  );
}
