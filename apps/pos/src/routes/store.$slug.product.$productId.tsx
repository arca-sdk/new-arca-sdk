import { track } from "@arca-sdk/telemetry/posthog";
import { useState } from "react";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Minus, Plus } from "lucide-react";
import { discountLabel } from "@arca-sdk/core/invoice";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import { api } from "../../convex/_generated/api";
import {
  packSizeLabel,
  ProductImage,
  ProductPrice,
  StockNote,
} from "#/components/store/storefront-product";
import { useStoreCart } from "#/components/store/use-store-cart";
import { MAX_LINE_QUANTITY } from "#/lib/store";

/** One product's page; rendered on the server, so it can be shared and indexed. */
export const Route = createFileRoute("/store/$slug/product/$productId")({
  loader: async ({ context, params }) => {
    const product = await context.queryClient.ensureQueryData(
      convexQuery(api.storefront.product, {
        slug: params.slug,
        productId: params.productId,
      }),
    );
    if (!product) throw notFound();
    return {
      name: product.name,
      description: product.description,
      imageUrl: product.imageUrl,
    };
  },
  head: ({ loaderData }) => ({
    meta: loaderData
      ? [
          { title: loaderData.name },
          ...(loaderData.description
            ? [{ name: "description", content: loaderData.description.slice(0, 160) }]
            : []),
          { property: "og:title", content: loaderData.name },
          ...(loaderData.imageUrl
            ? [{ property: "og:image", content: loaderData.imageUrl }]
            : []),
        ]
      : [],
  }),
  component: ProductPage,
  notFoundComponent: ProductGone,
});

function ProductPage() {
  const { slug, productId } = Route.useParams();
  const { data: product } = useSuspenseQuery(
    convexQuery(api.storefront.product, { slug, productId }),
  );
  const cart = useStoreCart(slug);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  // Unpublished or removed while the page was open.
  if (!product) return <ProductGone />;

  const inCart =
    cart.lines.find((line) => line.productId === product._id)?.quantity ?? 0;
  const left =
    product.available === null ? MAX_LINE_QUANTITY : product.available - inCart;
  const max = Math.max(0, Math.min(MAX_LINE_QUANTITY - inCart, left));

  return (
    <div className="grid gap-8 md:grid-cols-2">
      <ProductImage product={product} priority />
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{product.name}</h1>
          {packSizeLabel(product) && (
            <span className="text-sm text-muted-foreground">
              {packSizeLabel(product)}
            </span>
          )}
        </div>
        <ProductPrice product={product} className="text-xl" />
        {product.discount && (
          <p className="text-sm">
            Promoción <strong>{discountLabel(product.discount)}</strong>: se
            aplica en el carrito.
          </p>
        )}
        <StockNote product={product} />
        {max > 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon"
                aria-label="Una unidad menos"
                disabled={quantity <= 1}
                onClick={() => setQuantity((current) => Math.max(1, current - 1))}
              >
                <Minus />
              </Button>
              <span className="w-10 text-center tabular-nums" aria-live="polite">
                {Math.min(quantity, max)}
              </span>
              <Button
                variant="outline"
                size="icon"
                aria-label="Una unidad más"
                disabled={quantity >= max}
                onClick={() => setQuantity((current) => Math.min(max, current + 1))}
              >
                <Plus />
              </Button>
            </div>
            <Button
              size="lg"
              onClick={() => {
                cart.add(product._id, Math.min(quantity, max));
                track("store_product_added");
                setQuantity(1);
                setAdded(true);
              }}
            >
              Agregar al carrito
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {inCart > 0
              ? "Ya tenés en el carrito todas las unidades disponibles."
              : "No hay unidades disponibles."}
          </p>
        )}
        {added && (
          <p className="text-sm">
            Agregado.{" "}
            <Link
              to="/store/$slug/cart"
              params={{ slug }}
              className="underline underline-offset-4"
            >
              Ver el carrito
            </Link>
          </p>
        )}
        {product.description && (
          <p className="text-sm whitespace-pre-line text-muted-foreground">
            {product.description}
          </p>
        )}
        <Link
          to="/store/$slug"
          params={{ slug }}
          search={{}}
          className={buttonVariants({ variant: "link", className: "self-start px-0" })}
        >
          Seguir comprando
        </Link>
      </div>
    </div>
  );
}

function ProductGone() {
  const { slug } = Route.useParams();
  return (
    <div className="flex flex-col items-center gap-2 py-12 text-center">
      <h1 className="text-lg font-semibold">Producto no disponible</h1>
      <p className="text-sm text-muted-foreground">
        Este producto ya no está a la venta en la tienda.
      </p>
      <Link
        to="/store/$slug"
        params={{ slug }}
        search={{}}
        className={buttonVariants({ variant: "outline" })}
      >
        Ver los productos
      </Link>
    </div>
  );
}
