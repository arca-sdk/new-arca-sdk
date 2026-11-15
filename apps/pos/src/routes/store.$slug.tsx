import { createFileRoute, Link, notFound, Outlet } from "@tanstack/react-router";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { buttonVariants } from "@arca-sdk/ui/components/button";
import { api } from "../../convex/_generated/api";
import { StoreFrame } from "#/components/store/store-frame";
import { canonicalStoreUrl } from "#/lib/storefront-host";

/**
 * The online store of one business, at /store/<slug>: what buyers browse,
 * with no session and no Clerk (see the root layout). The store's header
 * is read on the server too, so a closed or unknown store answers 404.
 * A buyer's order page is not under it (see store.$slug_.order.$orderId),
 * so it still opens once the store is closed.
 */
export const Route = createFileRoute("/store/$slug")({
  loader: async ({ context, params }) => {
    const store = await context.queryClient.ensureQueryData(
      convexQuery(api.storefront.store, { slug: params.slug }),
    );
    if (!store) throw notFound();
    return { storeName: store.name, domain: store.domain };
  },
  head: ({ loaderData, matches }) => {
    const page = matches[matches.length - 1];
    return {
      meta: [{ title: loaderData?.storeName ?? "Tienda" }],
      // With a domain of its own, the store's one address is there.
      links:
        loaderData?.domain && page
          ? [{ rel: "canonical", href: canonicalStoreUrl(loaderData.domain, page.pathname) }]
          : [],
    };
  },
  component: StoreLayout,
  notFoundComponent: StoreNotFound,
});

function StoreLayout() {
  const { slug } = Route.useParams();
  const { data: store } = useSuspenseQuery(
    convexQuery(api.storefront.store, { slug }),
  );
  // Closed while the page was open.
  if (!store) return <StoreUnavailable />;
  return (
    <StoreFrame slug={slug} name={store.name}>
      <Outlet />
    </StoreFrame>
  );
}

/**
 * A 404 under the store: the store itself when it is closed or unknown,
 * or a page the store does not have (on a store's own domain, any path of
 * the POS, like /catalog, lands here too).
 */
function StoreNotFound() {
  const { slug } = Route.useParams();
  const { data: store } = useQuery(convexQuery(api.storefront.store, { slug }));
  if (!store) return <StoreUnavailable />;
  return (
    <StoreFrame slug={slug} name={store.name}>
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <h1 className="text-lg font-semibold">Página no encontrada</h1>
        <Link
          to="/store/$slug"
          params={{ slug }}
          search={{}}
          className={buttonVariants({ variant: "outline" })}
        >
          Ver los productos
        </Link>
      </div>
    </StoreFrame>
  );
}

function StoreUnavailable() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-2 px-4 text-center">
      <h1 className="text-xl font-semibold">Tienda no disponible</h1>
      <p className="text-sm text-muted-foreground">
        La dirección no corresponde a ninguna tienda abierta. Revisá el link
        que te pasaron.
      </p>
    </div>
  );
}
