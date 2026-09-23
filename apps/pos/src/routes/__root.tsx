import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router";
import { ClerkProvider, useAuth } from "@clerk/tanstack-react-start";
import type { QueryClient } from "@tanstack/react-query";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import type { ConvexReactClient } from "convex/react";
import { withTokenRetry } from "@arca-sdk/ui/lib/outage-auth";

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
 */
function RootLayout() {
  const { convexClient } = Route.useRouteContext();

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
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
