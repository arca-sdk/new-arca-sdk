import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
  useRouterState,
} from "@tanstack/react-router";
import { ClerkProvider, useAuth } from "@clerk/tanstack-react-start";
import type { QueryClient } from "@tanstack/react-query";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { withTokenRetry } from "@arca-sdk/ui/lib/outage-auth";

import { isStorefrontPath } from "#/lib/store";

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
      { title: "Caja · POS ARCA" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
});

/**
 * Clerk owns the session and `ConvexProviderWithClerk` hands its token to the
 * Convex client (refreshing it as needed), so reactive queries run as the
 * signed-in user.
 *
 * There is no shared chrome here on purpose: the register (`/`) faces the
 * customer and draws its own minimal header, while the back-office pages
 * share the navigation shell of the `_admin` layout.
 *
 * The online store (`/store/…`) is the exception: its buyers have no Clerk
 * session, so it gets a plain Convex client and never loads Clerk, which
 * would not work on the custom domains a store may get later anyway.
 */
function RootLayout() {
  const { convexClient } = Route.useRouteContext();
  const storefront = useRouterState({
    select: (state) => isStorefrontPath(state.location.pathname),
  });

  if (storefront) {
    return (
      <ConvexProvider client={convexClient}>
        <Outlet />
      </ConvexProvider>
    );
  }

  return (
    <ClerkProvider>
      <ConvexProviderWithClerk client={convexClient} useAuth={useConvexAuth}>
        <Outlet />
      </ConvexProviderWithClerk>
    </ClerkProvider>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <head>
        <HeadContent />
      </head>
      {/* A docked side panel (data-docked on its SheetContent, 24rem wide)
          keeps the page usable beside it, so where the screen can spare
          its width the page moves aside instead of going under it. */}
      <body className="motion-safe:transition-[padding] motion-safe:duration-200 xl:has-[[data-docked][data-open]]:pr-96">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
