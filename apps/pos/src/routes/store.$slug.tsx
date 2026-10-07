import {
  createFileRoute,
  Link,
  notFound,
  Outlet,
} from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { ShoppingCart } from "lucide-react";
import { buttonVariants } from "@arca-sdk/ui/components/button";
import { api } from "../../convex/_generated/api";
import { useStoreCart } from "#/components/store/use-store-cart";
import { cartUnits } from "#/lib/store-cart";

/**
 * The online store of one business, at /store/<slug>: what buyers browse,
 * with no session and no Clerk (see the root layout). The store's header
 * is read on the server too, so a closed or unknown store answers 404.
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
  const cart = useStoreCart(slug);
  const units = cartUnits(cart.lines);
  // Closed while the page was open.
  if (!store) return <StoreUnavailable />;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4">
      <header className="flex items-center justify-between gap-4 border-b py-4">
        <Link
          to="/store/$slug"
          params={{ slug }}
          search={{}}
          className="truncate text-lg font-semibold tracking-tight"
        >
          {store.name}
        </Link>
        <Link
          to="/store/$slug/cart"
          params={{ slug }}
          className={buttonVariants({ variant: "outline" })}
          aria-label={`Carrito, ${units} ${units === 1 ? "unidad" : "unidades"}`}
        >
          <ShoppingCart />
          Carrito
          {units > 0 && (
            <span className="rounded-full bg-primary px-1.5 text-xs leading-5 text-primary-foreground tabular-nums">
              {units}
            </span>
          )}
        </Link>
      </header>
      <main className="flex flex-1 flex-col gap-6 py-6">
        <Outlet />
      </main>
      <footer className="border-t py-4 text-xs text-muted-foreground">
        Precios en pesos argentinos, IVA incluido. Pagos procesados por
        Mercado Pago.
      </footer>
    </div>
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
