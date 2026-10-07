import { Link } from "@tanstack/react-router";
import { ShoppingCart } from "lucide-react";
import { buttonVariants } from "@arca-sdk/ui/components/button";
import { cartUnits } from "#/lib/store-cart";
import { useStoreCart } from "./use-store-cart";

/**
 * The storefront's chrome: the store's name, linking to its front page, the
 * cart button and the footer. Shared by the store's layout and the order
 * page, which lives outside it so a buyer's link keeps working after the
 * store closes.
 */
export function StoreFrame({
  slug,
  name,
  showCart = true,
  children,
}: {
  slug: string;
  name: string;
  showCart?: boolean;
  children: React.ReactNode;
}) {
  const cart = useStoreCart(slug);
  const units = cartUnits(cart.lines);
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4">
      <header className="flex items-center justify-between gap-4 border-b py-4">
        <Link
          to="/store/$slug"
          params={{ slug }}
          search={{}}
          className="truncate text-lg font-semibold tracking-tight"
        >
          {name}
        </Link>
        {showCart && (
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
        )}
      </header>
      <main className="flex flex-1 flex-col gap-6 py-6">{children}</main>
      <footer className="border-t py-4 text-xs text-muted-foreground">
        Precios en pesos argentinos, IVA incluido. Pagos procesados por
        Mercado Pago.
      </footer>
    </div>
  );
}
