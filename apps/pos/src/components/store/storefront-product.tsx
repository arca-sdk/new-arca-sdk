import { memo } from "react";
import { Link } from "@tanstack/react-router";
import { ImageOff } from "lucide-react";
import { discountLabel } from "@arca-sdk/core/invoice";
import { formatCents, formatNetContent } from "@arca-sdk/core/format";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import { cn } from "@arca-sdk/ui/lib/utils";
import type { StorefrontProduct } from "../../../convex/store";
import { unitSalePriceCents } from "#/lib/store";

/**
 * The pack size to show next to the name ("400 g"), unless the name already
 * says it, as most catalog names do ("Dulce de leche 400 g").
 */
export function packSizeLabel(
  product: Pick<StorefrontProduct, "name" | "netContent">,
): string | undefined {
  if (!product.netContent) return undefined;
  const label = formatNetContent(product.netContent);
  const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");
  return squash(product.name).includes(squash(label)) ? undefined : label;
}

/** The product's picture, or a placeholder of the same shape without one. */
export function ProductImage({
  product,
  className,
  priority = false,
}: {
  priority?: boolean;
  product: Pick<StorefrontProduct, "imageUrl" | "name">;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-muted",
        className,
      )}
    >
      {product.imageUrl ? (
        <img
          src={product.imageUrl}
          alt={product.name}
          loading={priority ? "eager" : "lazy"}
          className="size-full object-cover"
        />
      ) : (
        <ImageOff className="size-8 text-muted-foreground/50" aria-hidden />
      )}
    </div>
  );
}

/**
 * The price of one unit: struck through list price next to the sale price
 * when a percentage or sale-price promotion applies, else the list price.
 */
export function ProductPrice({
  product,
  className,
}: {
  product: StorefrontProduct;
  className?: string;
}) {
  const sale = unitSalePriceCents(product);
  return (
    <div className={cn("flex flex-wrap items-baseline gap-x-2", className)}>
      {sale < product.unitPriceCents && (
        <span className="text-sm text-muted-foreground line-through">
          {formatCents(product.unitPriceCents)}
        </span>
      )}
      <span className="font-semibold tabular-nums">{formatCents(sale)}</span>
    </div>
  );
}

/** The promotion's badge ("2x1", "-20%"), when the product has one. */
export function PromotionBadge({ product }: { product: StorefrontProduct }) {
  if (!product.discount) return null;
  return <Badge variant="secondary">{discountLabel(product.discount)}</Badge>;
}

/** "Sin stock", "Últimas 3", or nothing when there is plenty or stock is not tracked. */
export function StockNote({ product }: { product: StorefrontProduct }) {
  if (product.available === null || product.available > 5) return null;
  return (
    <span
      className={cn(
        "text-xs",
        product.available === 0 ? "text-destructive" : "text-amber-700 dark:text-amber-400",
      )}
    >
      {product.available === 0
        ? "Sin stock"
        : product.available === 1
          ? "Última unidad"
          : `Últimas ${product.available}`}
    </span>
  );
}

/** A product in the store's grid: picture, name, price and the add button. */
export const ProductCard = memo(function ProductCard({
  slug,
  product,
  inCart,
  priority,
  onAdd,
}: {
  slug: string;
  product: StorefrontProduct;
  /** Units of it already in the cart. */
  inCart: number;
  priority: boolean;
  onAdd: (productId: string) => void;
}) {
  const soldOut =
    product.available !== null && inCart >= product.available;
  const packSize = packSizeLabel(product);
  return (
    <div className="flex flex-col gap-2">
      <Link
        preloadDelay={200}
        to="/store/$slug/product/$productId"
        params={{ slug, productId: product._id }}
        className="group flex flex-col gap-2"
      >
        <div className="relative">
          <ProductImage product={product} priority={priority} />
          <div className="absolute top-2 left-2">
            <PromotionBadge product={product} />
          </div>
        </div>
        <span className="line-clamp-2 text-sm group-hover:underline">
          {product.name}
          {packSize && (
            <span className="text-muted-foreground"> · {packSize}</span>
          )}
        </span>
      </Link>
      <div className="mt-auto flex items-end justify-between gap-2">
        <div className="flex flex-col">
          <ProductPrice product={product} />
          <StockNote product={product} />
        </div>
        <Button
          size="sm"
          variant={inCart > 0 ? "secondary" : "default"}
          disabled={soldOut}
          onClick={() => onAdd(product._id)}
        >
          {inCart > 0 ? `Agregar (${inCart})` : "Agregar"}
        </Button>
      </div>
    </div>
  );
});
