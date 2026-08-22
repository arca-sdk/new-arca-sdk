import { createRouter } from "@tanstack/react-router";
import { ConvexQueryClient } from "@convex-dev/react-query";
import { QueryClient } from "@tanstack/react-query";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import {
  RouteErrorFallback,
  RouteNotFound,
} from "@arca-sdk/ui/components/query-state";
import { routeTree } from "./routeTree.gen";
import { env } from "./env";

export function getRouter() {
  const convexQueryClient = new ConvexQueryClient(env.VITE_CONVEX_URL);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: convexQueryClient.hashFn(),
        queryFn: convexQueryClient.queryFn(),
      },
    },
  });
  convexQueryClient.connect(queryClient);

  const router = createRouter({
    routeTree,
    /**
     * The Convex client is passed through the router context because the
     * providers live in `__root.tsx`: Clerk's `<ClerkProvider>` needs the
     * router (it navigates on sign-in), so it cannot wrap the router itself.
     */
    context: { queryClient, convexClient: convexQueryClient.convexClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultErrorComponent: ({ error, reset }) => (
      <RouteErrorFallback error={error} reset={reset} />
    ),
    defaultNotFoundComponent: RouteNotFound,
  });

  setupRouterSsrQueryIntegration({ router, queryClient });

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
