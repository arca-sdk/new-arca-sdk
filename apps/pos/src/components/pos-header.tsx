import { Fragment, type ReactNode } from "react";
import { Link, useMatches, useRouteContext } from "@tanstack/react-router";
import { useClerk } from "@clerk/tanstack-react-start";
import {
  BadgePercent,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  CreditCard,
  LogOut,
  Menu,
  Monitor,
  Package,
  ReceiptText,
  Settings,
  Store,
  Tag,
  Users,
} from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@arca-sdk/ui/components/dropdown-menu";
import { EnvironmentBadge } from "#/components/environment-badge.tsx";

const sales = [
  { to: "/", label: "Caja", icon: Monitor },
  { to: "/history", label: "Comprobantes", icon: ReceiptText },
  { to: "/reports", label: "Informes", icon: ChartNoAxesCombined },
] as const;

const products = [
  { to: "/catalog", label: "Catálogo", icon: Package },
  { to: "/promotions", label: "Promociones", icon: BadgePercent },
  { to: "/labels", label: "Etiquetas", icon: Tag },
  { to: "/online-store", label: "Tienda", icon: Store },
] as const;

const business = [
  { to: "/settings", label: "Configuración", icon: Settings },
  { to: "/billing", label: "Suscripción", icon: CreditCard },
] as const;
const team = { to: "/members/$", label: "Equipo", icon: Users } as const;

/** Caja faces the customer, so only the back office shows the row of shortcuts. */
export function PosHeader({ children }: { children: ReactNode }) {
  const clerk = useClerk();
  const { isAdmin } = useRouteContext({ from: "/_authed" });
  const path = useMatches({ select: (matches) => matches.at(-1)?.fullPath });
  const groups = [sales, products, isAdmin ? [...business, team] : business];
  const links = groups.flat();
  const current = links.find((link) => link.to === path);

  return (
    <header className="shrink-0 border-b print:hidden">
      <div className="flex min-h-12 items-center justify-between gap-2 px-4 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <div className="flex items-center gap-2 text-sm tracking-tight">
            <Link
              to="/"
              className="hidden font-medium text-muted-foreground hover:text-foreground sm:block"
            >
              POS ARCA
            </Link>
            <ChevronRight className="hidden size-3.5 text-muted-foreground sm:block" />
            <span className="font-semibold">{current?.label}</span>
          </div>
          <EnvironmentBadge />
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-3">
          {children}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="outline" size="lg" />}
              aria-label="Menú"
            >
              <Menu />
              <span className="hidden sm:inline">Menú</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              sideOffset={8}
              className="max-h-(--available-height) w-56 overflow-y-auto overscroll-contain"
            >
              {groups.map((group) => (
                <Fragment key={group[0].to}>
                  {group.map(({ to, label, icon: Icon }) => (
                    <DropdownMenuLinkItem
                      key={to}
                      render={
                        <Link
                          to={to}
                          activeProps={{ className: "bg-muted font-semibold" }}
                        />
                      }
                      className="min-h-10"
                    >
                      <Icon />
                      {label}
                      {to === path && <Check className="ml-auto" />}
                    </DropdownMenuLinkItem>
                  ))}
                  <DropdownMenuSeparator />
                </Fragment>
              ))}
              <DropdownMenuItem
                className="min-h-10"
                onClick={() => void clerk.signOut({ redirectUrl: "/sign-in" })}
              >
                <LogOut />
                Cerrar sesión
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {path !== "/" && (
        <nav
          aria-label="Secciones"
          className="mx-auto hidden max-w-4xl flex-wrap items-center justify-between gap-1 px-4 text-sm lg:flex"
        >
          {links.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              className="border-b-2 border-transparent px-1.5 py-2 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:border-foreground data-[status=active]:text-foreground"
            >
              {label}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}
