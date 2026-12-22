import { Link, Outlet, createFileRoute } from "@tanstack/react-router";
import { UserButton } from "@clerk/tanstack-react-start";
import { Authenticated } from "convex/react";
import { OrganizationSwitcher } from "@arca-sdk/members/organization-switcher";
import {
  MobileNav,
  MobileNavGroup,
  MobileNavLink,
} from "@arca-sdk/ui/components/mobile-nav";
import { UpdateBanner } from "@arca-sdk/ui/components/update-banner";
import { APP_VERSION } from "@arca-sdk/ui/lib/app-update";
import { ConnectionBanner } from "#/components/connection-banner.tsx";
import { EnvironmentBadge } from "#/components/environment-badge.tsx";
import { SubscriptionBanner } from "#/components/subscription-banner.tsx";

/**
 * Pathless layout for the back office (comprobantes, catálogo, promociones,
 * etiquetas, tienda online, configuración): the pages only the cashier or the owner opens. They share
 * the title bar with the full navigation, which the register deliberately
 * lacks because its screen is turned to the customer.
 */
export const Route = createFileRoute("/_authed/_admin")({
  component: AdminShell,
});

// The row of links does not fit a phone or a small tablet: below lg they sit
// behind the "Menú" button instead.
const navLinks = [
  { to: "/", label: "Caja" },
  { to: "/history", label: "Comprobantes" },
  { to: "/reports", label: "Informes" },
  { to: "/catalog", label: "Catálogo" },
  { to: "/promotions", label: "Promociones" },
  { to: "/labels", label: "Etiquetas" },
  { to: "/online-store", label: "Tienda" },
  { to: "/settings", label: "Configuración" },
  { to: "/billing", label: "Suscripción" },
] as const;

const navLinkClass =
  "rounded-md px-1.5 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground";

/** Where the owner adds cashiers; only admins see it. */
const teamLink = { to: "/members/$", label: "Equipo" } as const;

function AdminShell() {
  const { isAdmin } = Route.useRouteContext();
  const links = isAdmin ? [...navLinks, teamLink] : navLinks;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-4xl flex-col px-4 print:min-h-0 print:max-w-none print:px-0">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b py-4 print:hidden">
        <div className="flex items-center gap-3">
          <MobileNav className="lg:hidden">
            <MobileNavGroup label="Menú">
              {links.map((link) => (
                <MobileNavLink key={link.to} render={<Link to={link.to} />}>
                  {link.label}
                </MobileNavLink>
              ))}
            </MobileNavGroup>
          </MobileNav>
          <Link
            to="/"
            className="hidden text-base font-semibold tracking-tight whitespace-nowrap sm:block"
          >
            Caja · POS ARCA
          </Link>
          <EnvironmentBadge />
        </div>
        <div className="flex items-center gap-1 text-sm sm:gap-3">
          <OrganizationSwitcher pickerUrl="/business" />
          <UserButton />
        </div>
        <nav className="hidden w-full flex-wrap items-center justify-between gap-1 text-sm lg:flex">
          {links.map((link) => (
            <Link key={link.to} to={link.to} className={navLinkClass}>
              {link.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="flex flex-1 flex-col gap-6 py-8 print:py-0">
        <UpdateBanner className="print:hidden" />
        <ConnectionBanner className="print:hidden" />
        <Authenticated>
          <SubscriptionBanner className="print:hidden" />
        </Authenticated>
        <Outlet />
      </main>
      <footer className="flex justify-between gap-4 border-t py-4 text-xs text-muted-foreground print:hidden">
        <span>Facturación electrónica · WSFEv1 · ARCA</span>
        <span title="Versión de la caja">{APP_VERSION}</span>
      </footer>
    </div>
  );
}
