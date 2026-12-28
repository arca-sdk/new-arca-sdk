import { track } from "@arca-sdk/telemetry/posthog";
import { useId, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Minus, Plus, Trash2 } from "lucide-react";
import { formatCents } from "@arca-sdk/core/format";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import { api } from "../../convex/_generated/api";
import type { StorefrontProduct } from "../../convex/store";
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { ProductImage } from "#/components/store/storefront-product";
import { useStoreCart } from "#/components/store/use-store-cart";
import { buyerProblem, normalizeBuyer, storeCartTotals, STORE_ORDER_TTL_MS } from "#/lib/store";
import { checkoutTokenForCart, newCheckoutToken, pendingCheckoutKey } from "#/lib/store-cart";
import { createStoreCheckout } from "#/server/store";

/**
 * The cart and the checkout in one page: the lines priced live from the
 * store (with its promotions), the buyer's contact, and the button that
 * places the order and goes to Mercado Pago to pay it.
 */
export const Route = createFileRoute("/store/$slug/cart")({
  head: () => ({ meta: [{ title: "Carrito" }] }),
  component: CartPage,
});

interface CartRow {
  productId: string;
  quantity: number;
  product: StorefrontProduct | undefined;
}

function CartPage() {
  const { slug } = Route.useParams();
  const cart = useStoreCart(slug);
  const { data: store } = useSuspenseQuery(convexQuery(api.storefront.store, { slug }));
  const productIds = cart.lines.map((line) => line.productId);
  const cartQuery = useQuery(
    convexQuery(api.storefront.cart, productIds.length === 0 ? "skip" : { slug, productIds }),
  );

  if (cart.lines.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <h1 className="text-lg font-semibold">Tu carrito está vacío</h1>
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
  if (!cartQuery.data) {
    return (
      <QueryPending
        queries={[cartQuery]}
        loading="Cargando el carrito…"
        message="No se pudo cargar el carrito."
      />
    );
  }

  const byId = new Map<string, StorefrontProduct>(
    cartQuery.data.map((product) => [product._id, product]),
  );
  const rows: CartRow[] = cart.lines.map((line) => ({
    ...line,
    product: byId.get(line.productId),
  }));
  const sellable = rows.filter(
    (row): row is CartRow & { product: StorefrontProduct } => row.product !== undefined,
  );
  const totals = storeCartTotals(sellable);
  const lineTotals = new Map(
    sellable.map((row, index) => [row.productId, totals.lineTotalsCents[index]]),
  );
  const problem = rows.some((row) => !row.product)
    ? "Sacá del carrito lo que ya no está disponible para seguir."
    : sellable.some(
          (row) => row.product.available !== null && row.quantity > row.product.available,
        )
      ? "Ajustá las cantidades a las unidades disponibles para seguir."
      : undefined;

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <section className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold tracking-tight">Carrito</h1>
        <ul className="flex flex-col divide-y">
          {rows.map((row) => (
            <CartLineRow
              key={row.productId}
              slug={slug}
              row={row}
              totalCents={lineTotals.get(row.productId)}
              onQuantity={(quantity) => cart.setQuantity(row.productId, quantity)}
              onRemove={() => cart.remove(row.productId)}
            />
          ))}
        </ul>
      </section>
      <aside className="flex flex-col gap-4 lg:sticky lg:top-6 lg:self-start">
        <div className="flex flex-col gap-1 rounded-xl border p-4">
          {totals.listCents > totals.totalCents && (
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>Ahorrás</span>
              <span className="tabular-nums">
                {formatCents(totals.listCents - totals.totalCents)}
              </span>
            </div>
          )}
          <div className="flex justify-between text-lg font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatCents(totals.totalCents)}</span>
          </div>
        </div>
        {store?.acceptsOrders ? (
          <CheckoutForm
            slug={slug}
            lines={sellable.map(({ productId, quantity }) => ({ productId, quantity }))}
            quotedTotalCents={totals.totalCents}
            checkoutNote={store.checkoutNote}
            blocked={problem}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Esta tienda todavía no recibe pedidos online.
          </p>
        )}
      </aside>
    </div>
  );
}

function CartLineRow({
  slug,
  row,
  totalCents,
  onQuantity,
  onRemove,
}: {
  slug: string;
  row: CartRow;
  totalCents: number | undefined;
  onQuantity: (quantity: number) => void;
  onRemove: () => void;
}) {
  const { product } = row;
  const max = product?.available ?? undefined;
  return (
    <li className="flex gap-4 py-4">
      <ProductImage
        product={product ?? { name: "", imageUrl: undefined }}
        className="size-20 shrink-0"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-start justify-between gap-4">
          {product ? (
            <Link
              to="/store/$slug/product/$productId"
              params={{ slug, productId: product._id }}
              className="line-clamp-2 text-sm hover:underline"
            >
              {product.name}
            </Link>
          ) : (
            <span className="text-sm text-muted-foreground">
              Este producto ya no está disponible.
            </span>
          )}
          {product && totalCents !== undefined && (
            <div className="flex flex-col items-end">
              {totalCents < product.unitPriceCents * row.quantity && (
                <span className="text-xs whitespace-nowrap text-muted-foreground line-through tabular-nums">
                  {formatCents(product.unitPriceCents * row.quantity)}
                </span>
              )}
              <span className="font-medium whitespace-nowrap tabular-nums">
                {formatCents(totalCents)}
              </span>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          {product ? (
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Una unidad menos"
                onClick={() => onQuantity(row.quantity - 1)}
              >
                <Minus />
              </Button>
              <span className="w-8 text-center text-sm tabular-nums">{row.quantity}</span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Una unidad más"
                disabled={max !== undefined && max !== null && row.quantity >= max}
                onClick={() => onQuantity(row.quantity + 1)}
              >
                <Plus />
              </Button>
            </div>
          ) : (
            <span />
          )}
          <Button variant="ghost" size="sm" onClick={onRemove}>
            <Trash2 />
            Quitar
          </Button>
        </div>
        {product?.available !== null &&
          product?.available !== undefined &&
          row.quantity > product.available && (
            <p className="text-xs text-destructive">
              {product.available === 0 ? "Se agotó." : `Quedan ${product.available} unidades.`}
            </p>
          )}
      </div>
    </li>
  );
}

function CheckoutForm({
  slug,
  lines,
  quotedTotalCents,
  checkoutNote,
  blocked,
}: {
  slug: string;
  lines: { productId: string; quantity: number }[];
  quotedTotalCents: number;
  checkoutNote: string | undefined;
  /** Why the cart cannot be ordered as it is, if it cannot. */
  blocked: string | undefined;
}) {
  const fieldId = useId();
  const navigate = useNavigate();
  const [buyer, setBuyer] = useState({ name: "", email: "", phone: "" });
  const [touched, setTouched] = useState(false);
  const normalized = normalizeBuyer(buyer);
  const problem = buyerProblem(normalized);
  const [attempt, setAttempt] = useState(() => {
    try {
      return window.sessionStorage.getItem(pendingCheckoutKey(slug));
    } catch {
      return null;
    }
  });
  const savedToken = checkoutTokenForCart(attempt, lines);
  const resume = useQuery(
    convexQuery(api.storefront.resume, savedToken ? { slug, token: savedToken } : "skip"),
  );
  const previous = resume.data;
  const finished =
    previous && ["expired", "cancelled", "refunded", "charged_back"].includes(previous.state);
  const recovering = !!savedToken && resume.isPending;
  const checkout = useMutation({
    mutationFn: () => {
      const token = savedToken && !finished ? savedToken : newCheckoutToken();
      const record = JSON.stringify({ token, lines });
      setAttempt(record);
      try {
        window.sessionStorage.setItem(pendingCheckoutKey(slug), record);
      } catch {
        // An in-memory retry still works when browser storage is unavailable.
      }
      return createStoreCheckout({
        data: { slug, token, buyer: normalized, items: lines, quotedTotalCents },
      });
    },
    onSuccess: (result) => {
      track("store_order_placed");
      // Replace the form in history. Back from Mercado Pago lands on this
      // same order even if opening the provider fails.
      void navigate({
        to: "/store/$slug/order/$orderId",
        params: { slug, orderId: result.orderId },
        search: { token: result.token, pay: true },
        replace: true,
      });
    },
  });

  if (savedToken && previous && !finished && !checkout.isPending) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">Ya guardamos tu pedido. Consultalo antes de volver a pagar.</p>
        <Link
          to="/store/$slug/order/$orderId"
          params={{ slug, orderId: previous.orderId }}
          search={{ token: savedToken }}
          className={buttonVariants({ size: "lg" })}
        >
          Ver mi pedido
        </Link>
      </div>
    );
  }

  function field(name: keyof typeof buyer, label: string, type: string, autoComplete: string) {
    return (
      <Field>
        <FieldLabel htmlFor={`${fieldId}-${name}`}>{label}</FieldLabel>
        <Input
          id={`${fieldId}-${name}`}
          type={type}
          autoComplete={autoComplete}
          value={buyer[name]}
          onChange={(event) => setBuyer({ ...buyer, [name]: event.target.value })}
        />
      </Field>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (problem || blocked || recovering || checkout.isPending || checkout.isSuccess)
          return;
        checkout.mutate();
      }}
    >
      <h2 className="font-semibold">Tus datos</h2>
      <FieldGroup>
        {field("name", "Nombre y apellido", "text", "name")}
        {field("email", "Email", "email", "email")}
        <Field>
          <FieldLabel htmlFor={`${fieldId}-phone`}>Teléfono</FieldLabel>
          <Input
            id={`${fieldId}-phone`}
            type="tel"
            autoComplete="tel"
            value={buyer.phone}
            onChange={(event) => setBuyer({ ...buyer, phone: event.target.value })}
          />
          <FieldDescription>Con código de área, por si hay que avisarte algo.</FieldDescription>
        </Field>
      </FieldGroup>
      <p className="text-sm text-muted-foreground">
        Te reservamos los productos por {STORE_ORDER_TTL_MS / 60_000} minutos al iniciar el
        pago.
      </p>
      {checkoutNote && (
        <p className="rounded-lg bg-muted p-3 text-sm whitespace-pre-line">{checkoutNote}</p>
      )}
      {blocked && <p className="text-sm text-destructive">{blocked}</p>}
      {touched && problem && !blocked && <p className="text-sm text-destructive">{problem}</p>}
      {checkout.isError && (
        <p className="text-sm text-destructive">{(checkout.error as Error).message}</p>
      )}
      <Button
        type="submit"
        size="lg"
        disabled={
          checkout.isPending || checkout.isSuccess || recovering || blocked !== undefined
        }
      >
        {checkout.isPending || checkout.isSuccess
          ? "Abriendo Mercado Pago…"
          : "Pagar con Mercado Pago"}
      </Button>
    </form>
  );
}
