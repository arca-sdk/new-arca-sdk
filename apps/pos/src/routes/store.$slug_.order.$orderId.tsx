import { track } from "@arca-sdk/telemetry/posthog";
import { useEffect, useRef } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import type { FunctionReturnType } from "convex/server";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { formatCents, formatTimestamp } from "@arca-sdk/core/format";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import { api } from "../../convex/_generated/api";
import { StoreFrame } from "#/components/store/store-frame";
import { useStoreCart } from "#/components/store/use-store-cart";
import { pendingCheckoutKey } from "#/lib/store-cart";
import { syncStoreOrder } from "#/server/store";

/**
 * An order as its buyer follows it: where Mercado Pago sends them back,
 * and the link to keep. The order's secret travels in `token`; Mercado
 * Pago adds its own parameters, which the page ignores and asks its API
 * instead (see syncStoreOrder). Outside the store's layout (`$slug_`): the
 * order is found by its id and secret alone, so the link keeps working
 * after the store closes or changes its address.
 */
export const Route = createFileRoute("/store/$slug_/order/$orderId")({
  validateSearch: (search: Record<string, unknown>): { token: string } => ({
    token: typeof search.token === "string" ? search.token : "",
  }),
  head: () => ({ meta: [{ title: "Tu pedido" }] }),
  component: OrderPage,
});

/** How often, and how many times, a pending order asks Mercado Pago again. */
const SYNC_INTERVAL_MS = 15_000;
const SYNC_ATTEMPTS = 8;

/** A short, readable order number for the buyer to quote. */
function orderNumber(orderId: string): string {
  return orderId.slice(-6).toUpperCase();
}

function OrderPage() {
  const { slug, orderId } = Route.useParams();
  const { token } = Route.useSearch();
  const cart = useStoreCart(slug);
  const { data: order, isPending } = useQuery(
    convexQuery(api.storefront.order, { orderId, token }),
  );
  const sync = useMutation({
    mutationFn: () => syncStoreOrder({ data: { orderId, token } }),
  });

  // The webhook usually records the payment first, and the live query
  // shows it; asking Mercado Pago from here covers a late or lost webhook
  // (and localhost, where it never comes). An expired order is asked too:
  // a payment approved before it expired may only be heard of now. A paid
  // one is asked once per visit: a second payment of it, or a refund, may
  // only be heard of here too.
  const attempts = useRef(0);
  const askedPaid = useRef(false);
  const status = order?.status;
  useEffect(() => {
    if (status === "paid" && !askedPaid.current) {
      askedPaid.current = true;
      sync.mutate();
    }
    if (status !== "pending" && status !== "expired") return;
    const run = () => {
      if (attempts.current >= SYNC_ATTEMPTS) return;
      attempts.current += 1;
      sync.mutate();
    };
    run();
    const timer = setInterval(run, SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [status]);

  // The cart that became this order empties once it is paid.
  useEffect(() => {
    if (status !== "paid") return;
    try {
      if (window.localStorage.getItem(pendingCheckoutKey(slug)) === orderId) {
        window.localStorage.removeItem(pendingCheckoutKey(slug));
        cart.clear();
      }
    } catch {
      // Without storage there is nothing to clear.
    }
  }, [status]);

  if (isPending) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        Cargando el pedido…
      </p>
    );
  }
  if (!order) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
        <h1 className="text-lg font-semibold">No encontramos el pedido</h1>
        <p className="text-sm text-muted-foreground">
          Revisá que el link esté completo.
        </p>
      </div>
    );
  }

  const storeSlug = order.store?.slug ?? slug;
  return (
    <StoreFrame
      slug={storeSlug}
      name={order.store?.name ?? "Tu pedido"}
      showCart={false}
    >
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <OrderStatus order={order} />
        {(order.status === "pending" || order.status === "expired") && (
          <div className="flex flex-wrap gap-2">
            {order.checkoutUrl && (
              <a
                href={order.checkoutUrl}
                onClick={() => track("store_checkout_opened")}
                className={buttonVariants({ size: "lg" })}
              >
                {order.paymentStatus === "rejected" || order.paymentStatus === "cancelled"
                  ? "Reintentar el pago"
                  : "Pagar con Mercado Pago"}
              </a>
            )}
            <Button
              variant="outline"
              size="lg"
              disabled={sync.isPending}
              onClick={() => {
                attempts.current = 0;
                sync.mutate();
              }}
            >
              {sync.isPending ? "Consultando…" : "Ya pagué, actualizar"}
            </Button>
          </div>
        )}
        {sync.isError && order.status !== "paid" && (
          <p className="text-sm text-destructive">{(sync.error as Error).message}</p>
        )}
        {order.store?.checkoutNote && order.status === "paid" && (
          <p className="rounded-lg bg-muted p-3 text-sm whitespace-pre-line">
            {order.store.checkoutNote}
          </p>
        )}
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">
            Pedido #{orderNumber(order._id)} · {formatTimestamp(order.createdAt)}
          </h2>
          <ul className="flex flex-col divide-y rounded-xl border">
            {order.items.map((item, index) => (
              <li key={index} className="flex justify-between gap-4 px-4 py-3 text-sm">
                <span>
                  {item.quantity} × {item.name}
                </span>
                <span className="tabular-nums">{formatCents(item.totalCents)}</span>
              </li>
            ))}
            <li className="flex justify-between gap-4 px-4 py-3 font-semibold">
              <span>Total</span>
              <span className="tabular-nums">{formatCents(order.totalCents)}</span>
            </li>
          </ul>
        </section>
        <p className="text-xs text-muted-foreground">
          Guardá este link para volver a ver tu pedido.
        </p>
        {order.store && (
          <Link
            to="/store/$slug"
            params={{ slug: order.store.slug }}
            search={{}}
            className={buttonVariants({ variant: "link", className: "self-start px-0" })}
          >
            Volver a {order.store.name}
          </Link>
        )}
      </div>
    </StoreFrame>
  );
}

type BuyerOrder = NonNullable<FunctionReturnType<typeof api.storefront.order>>;

function OrderStatus({ order }: { order: BuyerOrder }) {
  if (order.status === "paid") {
    return (
      <Headline
        icon={<CheckCircle2 className="size-8 text-emerald-600" />}
        title={`¡Gracias, ${order.buyerName.split(" ")[0]}! Tu pago fue aprobado.`}
        text="La tienda ya tiene tu pedido."
      />
    );
  }
  if (order.status === "expired") {
    return (
      <Headline
        icon={<XCircle className="size-8 text-muted-foreground" />}
        title="El pedido venció sin pagarse"
        text="Si todavía querés los productos, volvé a armar el carrito."
      />
    );
  }
  if (order.paymentStatus === "rejected" || order.paymentStatus === "cancelled") {
    return (
      <Headline
        icon={<XCircle className="size-8 text-destructive" />}
        title="El pago no se aprobó"
        text="Podés reintentarlo con otro medio de pago."
      />
    );
  }
  if (order.paymentStatus === "approved") {
    return (
      <Headline
        icon={<Clock className="size-8 text-amber-600" />}
        title="Recibimos un pago que no coincide con el pedido"
        text="La tienda lo va a revisar y se va a comunicar con vos."
      />
    );
  }
  if (order.paymentStatus) {
    return (
      <Headline
        icon={<Clock className="size-8 text-amber-600" />}
        title="Tu pago está en proceso"
        text="Mercado Pago nos avisa apenas se acredite. Esta página se actualiza sola."
      />
    );
  }
  return (
    <Headline
      icon={<Clock className="size-8 text-muted-foreground" />}
      title="Falta pagar el pedido"
      text="Si ya pagaste, esperá unos segundos: esta página se actualiza sola."
    />
  );
}

function Headline({
  icon,
  title,
  text,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className="flex items-start gap-3">
      {icon}
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}
