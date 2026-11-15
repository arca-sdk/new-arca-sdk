import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { api } from "../../convex/_generated/api";
import { StoreFrame } from "#/components/store/store-frame";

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
    return { storeName: store.name };
  },
  head: ({ loaderData }) => ({
    meta: [{ title: loaderData?.storeName ?? "Tienda" }],
  }),
  component: StoreLayout,
  notFoundComponent: StoreUnavailable,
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
