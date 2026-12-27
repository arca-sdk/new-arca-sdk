import { createRouter } from "@tanstack/react-router";
import { ConvexQueryClient, convexQuery } from "@convex-dev/react-query";
import { api } from "../convex/_generated/api";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { routeTree } from "./routeTree.gen";
import { env } from "./env";
import { reportUnexpected } from "@arca-sdk/telemetry/monitoring";
import { startPostHog } from "@arca-sdk/telemetry/posthog";
import { storefrontRewrite } from "./lib/storefront-host";

export function getRouter() {
  const convexQueryClient = new ConvexQueryClient(env.VITE_CONVEX_URL);
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => reportUnexpected(error) }),
    mutationCache: new MutationCache({
      onError: (error, _variables, _result, mutation) => {
        if (!mutation.meta?.reportedByConvex) reportUnexpected(error);
      },
    }),
    defaultOptions: {
      queries: {
        queryKeyHashFn: convexQueryClient.hashFn(),
        queryFn: convexQueryClient.queryFn(),
      },
      /**
       * React Query's default holds a mutation back while the browser says
       * it is offline and sends it by itself when the network returns. For
       * a factura or a sale that is a request nobody is waiting for any
       * more, fired minutes later, and a screen stuck on "Facturando…" in
       * the meantime. Sent at once, it fails at once and the user decides
       * whether to retry.
       */
      mutations: { networkMode: "always" },
    },
  });
  // Convex keeps watching every cached argument set until React Query
  // removes it. Give transient lookups one second for a quick remount
  // after the last observer leaves. Keep shared app data warm as usual.
  if (!import.meta.env.SSR) {
    for (const query of [
      api.analytics.listDailyTotals,
      api.analytics.listProductDays,
      api.analytics.listProductSales,
      api.invoices.listInvoices,
      api.invoices.listRecentInvoices,
      api.sales.listSales,
      api.sales.listRecentSales,
      api.products.productByBarcode,
      api.products.productsByBarcodes,
      api.products.productsByIds,
      api.products.stockByIds,
      api.products.searchProducts,
      api.stock.listStockMovements,
      api.returns.findTicketByCode,
      api.returns.findInvoicesByNumber,
      api.returns.getReturnable,
      api.returns.returnStateByOperation,
      api.storefront.cart,
      api.storefront.order,
      api.storefront.product,
      api.storefront.search,
    ]) {
      const [kind, name] = convexQuery(query, "skip").queryKey;
      queryClient.setQueryDefaults([kind, name], { gcTime: 1000 });
    }
  }
  convexQueryClient.connect(queryClient);

  const router = createRouter({
    routeTree,
    /**
     * The Convex client is passed through the router context because the
     * providers live in `__root.tsx`: Clerk's `<ClerkProvider>` needs the
     * router (it navigates on sign-in), so it cannot wrap the router itself.
     */
    context: {
      queryClient,
      convexClient: convexQueryClient.convexClient,
      serverHttpClient: convexQueryClient.serverHttpClient,
    },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    /** A store on its own domain serves its pages at the root (see storefront-host.ts). */
    rewrite: storefrontRewrite,
  });

  setupRouterSsrQueryIntegration({ router, queryClient });
  if (!import.meta.env.SSR) startPostHog(router, "pos", env);

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
