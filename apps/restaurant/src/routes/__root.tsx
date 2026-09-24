import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router";
import {
  ClerkProvider,
  OrganizationSwitcher,
  Show,
  UserButton,
  useAuth,
} from "@clerk/tanstack-react-start";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import type { ConvexReactClient } from "convex/react";
import { withTokenRetry } from "@arca-sdk/ui/lib/outage-auth";
import { Badge } from "@arca-sdk/ui/components/badge";
import {
  MobileNav,
  MobileNavGroup,
  MobileNavLink,
} from "@arca-sdk/ui/components/mobile-nav";
import { cn } from "@arca-sdk/ui/lib/utils";
import { settingsQueryOptions } from "#/lib/queries";

import appCss from "../styles.css?url";

interface MyRouterContext {
  queryClient: QueryClient;
  convexClient: ConvexReactClient;
}

/**
 * Clerk's `useAuth` as Convex sees it: a token request that fails because
 * the network is down is repeated instead of signing the page out of Convex.
 */
const useConvexAuth = withTokenRetry(useAuth);

export const Route = createRootRouteWithContext<MyRouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Salón · Resto ARCA" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
});

function EnvironmentBadge({ isCashier }: { isCashier: boolean }) {
  // getSettings is cashier-gated in the server, so only ask as the cashier.
  const { data: settings } = useQuery({
    ...settingsQueryOptions,
    enabled: isCashier,
  });
  if (!settings?.configured) return null;
  return settings.environment === "production" ? (
    <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
      Producción
    </Badge>
  ) : (
    <Badge className="bg-amber-500/15 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400">
      Homologación
    </Badge>
  );
}

/**
 * Clerk owns the session and `ConvexProviderWithClerk` hands its token to the
 * Convex client (refreshing it as needed), so reactive queries run as the
 * signed-in staff member of the active organization.
 */
function RootLayout() {
  const { convexClient } = Route.useRouteContext();

  return (
    <ClerkProvider>
      <ConvexProviderWithClerk client={convexClient} useAuth={useConvexAuth}>
        <AppShell />
      </ConvexProviderWithClerk>
    </ClerkProvider>
  );
}

const waiterNavLinks = [{ to: "/", label: "Mesas" }] as const;
const cashierNavLinks = [
  ...waiterNavLinks,
  { to: "/catalog", label: "Carta" },
  { to: "/manage", label: "Salón" },
  { to: "/settings", label: "Configuración" },
] as const;

const navLinkClass =
  "rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground";

function AppShell() {
  // The cashier is the org admin; waiters only get the tables page.
  const { orgRole, isSignedIn } = useAuth();
  const isCashier = orgRole === "org:admin";
  // Below lg the row of links does not fit: they sit behind the "Menú" button.
  const navLinks = isCashier ? cashierNavLinks : waiterNavLinks;
  const badges = (
    <>
      <Badge className="bg-sky-500/15 text-sky-600 dark:bg-sky-400/15 dark:text-sky-400">
        {isCashier ? "Cajero" : "Mozo"}
      </Badge>
      <EnvironmentBadge isCashier={isCashier} />
    </>
  );

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4">
      <header className="flex items-center justify-between gap-4 border-b py-4">
        <div className="flex items-center gap-3">
          <Show when="signed-in">
            <MobileNav className="lg:hidden">
              <MobileNavGroup label="Menú">
                {navLinks.map((link) => (
                  <MobileNavLink key={link.to} render={<Link to={link.to} />}>
                    {link.label}
                  </MobileNavLink>
                ))}
              </MobileNavGroup>
              {/* The badges have no room in a phone's title bar. */}
              <MobileNavGroup className="flex-row sm:hidden">
                {badges}
              </MobileNavGroup>
            </MobileNav>
          </Show>
          <Link
            to="/"
            className={cn(
              "text-base font-semibold tracking-tight whitespace-nowrap",
              // Signed in, a phone's title bar has no room for it.
              isSignedIn && "hidden md:block",
            )}
          >
            Salón · Resto ARCA
          </Link>
          <Show when="signed-in">
            <div className="hidden items-center gap-3 sm:flex">{badges}</div>
          </Show>
        </div>
        <Show when="signed-in">
          <div className="flex items-center gap-3 text-sm">
            <nav className="hidden items-center gap-1 lg:flex">
              {navLinks.map((link) => (
                <Link key={link.to} to={link.to} className={navLinkClass}>
                  {link.label}
                </Link>
              ))}
            </nav>
            <div className="flex items-center gap-2">
              <OrganizationSwitcher
                hidePersonal
                afterSelectOrganizationUrl="/"
                afterCreateOrganizationUrl="/"
              />
              <UserButton />
            </div>
          </div>
        </Show>
      </header>
      <main className="flex-1 py-8">
        <Outlet />
      </main>
      <footer className="border-t py-4 text-xs text-muted-foreground">
        Mesas · Comandas · WSFEv1 · ARCA
      </footer>
    </div>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
