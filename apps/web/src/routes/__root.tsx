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
import { Badge } from "@arca-sdk/ui/components/badge";
import { settingsQueryOptions } from "#/lib/queries";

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
      { title: "Facturador ARCA" },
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

function AppShell() {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4">
      <header className="flex items-center justify-between gap-4 border-b py-4">
        <div className="flex items-center gap-3">
          <Link to="/" className="text-base font-semibold tracking-tight">
            Facturador ARCA
          </Link>
          {/* Both read the signed-in user's data, so they only mount once Clerk
              reports a session. */}
          <Show when="signed-in">
            <EnvironmentBadge />
          </Show>
        </div>
        <Show when="signed-in">
          <nav className="flex items-center gap-1 text-sm">
            <Link
              to="/"
              className="rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground"
            >
              Facturar
            </Link>
            <Link
              to="/history"
              className="rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground"
            >
              Comprobantes
            </Link>
            <Link
              to="/settings"
              className="rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground"
            >
              Configuración
            </Link>
            <div className="ml-2 flex items-center">
              <UserButton />
            </div>
          </nav>
        </Show>
      </header>
      <main className="flex-1 py-8">
        <Outlet />
      </main>
      <footer className="border-t py-4 text-xs text-muted-foreground">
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
