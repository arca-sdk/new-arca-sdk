import { Link, Outlet, createFileRoute } from "@tanstack/react-router";
import { UserButton } from "@clerk/tanstack-react-start";
import { UpdateBanner } from "@arca-sdk/ui/components/update-banner";
import { APP_VERSION } from "@arca-sdk/ui/lib/app-update";
import { ConnectionBanner } from "#/components/connection-banner.tsx";
import { EnvironmentBadge } from "#/components/environment-badge.tsx";

/**
 * Pathless layout for the back office (comprobantes, catálogo, promociones,
 * etiquetas, configuración): the pages only the cashier or the owner opens. They share
 * the title bar with the full navigation, which the register deliberately
 * lacks because its screen is turned to the customer.
 */
export const Route = createFileRoute("/_authed/_admin")({
  component: AdminShell,
});

const navLinkClass =
  "rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground";

function AdminShell() {
  const { isAdmin } = Route.useRouteContext();

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-4xl flex-col px-4 print:min-h-0 print:max-w-none print:px-0">
      <header className="flex items-center justify-between gap-4 border-b py-4 print:hidden">
        <div className="flex items-center gap-3">
          <Link to="/" className="text-base font-semibold tracking-tight">
            Caja · POS ARCA
          </Link>
          <EnvironmentBadge />
        </div>
        <nav className="flex items-center gap-1 text-sm">
          <Link to="/" className={navLinkClass}>
            Caja
          </Link>
          <Link to="/history" className={navLinkClass}>
            Comprobantes
          </Link>
          <Link to="/reports" className={navLinkClass}>
            Informes
          </Link>
          <Link to="/catalog" className={navLinkClass}>
            Catálogo
          </Link>
          <Link to="/promotions" className={navLinkClass}>
            Promociones
          </Link>
          <Link to="/labels" className={navLinkClass}>
            Etiquetas
          </Link>
          <Link to="/settings" className={navLinkClass}>
            Configuración
          </Link>
          {isAdmin ? (
            <Link to="/members/$" className={navLinkClass}>
              Equipo
            </Link>
          ) : null}
          <div className="ml-2 flex items-center">
            <UserButton />
          </div>
        </nav>
      </header>
      <main className="flex flex-1 flex-col gap-6 py-8 print:py-0">
        <UpdateBanner className="print:hidden" />
        <ConnectionBanner className="print:hidden" />
        <Outlet />
      </main>
      <footer className="flex justify-between gap-4 border-t py-4 text-xs text-muted-foreground print:hidden">
        <span>Facturación electrónica · WSFEv1 · ARCA</span>
        <span title="Versión de la caja">{APP_VERSION}</span>
      </footer>
    </div>
  );
}
