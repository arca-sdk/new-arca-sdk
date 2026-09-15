import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router";
import {
  ClerkProvider,
  Show,
  UserButton,
  useAuth,
} from "@clerk/tanstack-react-start";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import type { ConvexReactClient } from "convex/react";
import { WifiOff } from "lucide-react";
import { Badge } from "@arca-sdk/ui/components/badge";
import { settingsQueryOptions } from "#/lib/queries";
import { useServerConnection } from "#/lib/connection.ts";

import appCss from "../styles.css?url";

interface MyRouterContext {
  queryClient: QueryClient;
  convexClient: ConvexReactClient;
}

export const Route = createRootRouteWithContext<MyRouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Caja · POS ARCA" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
});

function EnvironmentBadge() {
  const { data: settings } = useQuery(settingsQueryOptions);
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
 * signed-in user.
 */
function RootLayout() {
  const { convexClient } = Route.useRouteContext();

  return (
    <ClerkProvider>
      <ConvexProviderWithClerk client={convexClient} useAuth={useAuth}>
        <AppShell />
      </ConvexProviderWithClerk>
    </ClerkProvider>
  );
}

/**
 * Shown on every page while the server is unreachable, so an outage is
 * never mistaken for a frozen app. The register keeps ringing up items from
 * its copy of the catalog; everything that writes (billing, catalog edits)
 * waits for the link, and each billing call is safe to repeat.
 */
function ConnectionBanner() {
  const { offline } = useServerConnection();
  if (!offline) return null;
  return (
    <div
      role="alert"
      className="flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300"
    >
      <WifiOff className="size-5 shrink-0" aria-hidden />
      <div>
        <p className="font-medium">Sin conexión con el servidor.</p>
        <p>
          En la caja se puede seguir escaneando con el catálogo ya cargado.
          Facturar, registrar ventas y editar el catálogo esperan a que vuelva
          la conexión.
        </p>
      </div>
    </div>
  );
}

const navLinkClass =
  "rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground";

function AppShell() {
  // The shell is pinned to the viewport so the cash register can keep its
  // total on screen and scroll only the item list. Pages taller than the
  // viewport scroll inside <main>.
  return (
    <div className="mx-auto flex h-dvh w-full max-w-4xl flex-col px-4 print:h-auto print:max-w-none print:px-0">
      <header className="flex items-center justify-between gap-4 border-b py-4 print:hidden">
        <div className="flex items-center gap-3">
          <Link to="/" className="text-base font-semibold tracking-tight">
            Caja · POS ARCA
          </Link>
          {/* Reads the signed-in user's data, so it only mounts once Clerk
              reports a session. */}
          <Show when="signed-in">
            <EnvironmentBadge />
          </Show>
        </div>
        <Show when="signed-in">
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
            <Link to="/labels" className={navLinkClass}>
              Etiquetas
            </Link>
            <Link to="/settings" className={navLinkClass}>
              Configuración
            </Link>
            <div className="ml-2 flex items-center">
              <UserButton />
            </div>
          </nav>
        </Show>
      </header>
      <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto py-8 print:overflow-visible print:py-0">
        <Show when="signed-in">
          <ConnectionBanner />
        </Show>
        <Outlet />
      </main>
      <footer className="border-t py-4 text-xs text-muted-foreground print:hidden">
        Facturación electrónica · WSFEv1 · ARCA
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
