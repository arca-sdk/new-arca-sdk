import { track } from "@arca-sdk/telemetry/posthog";
import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useHydrated } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { formatCents, formatTimestamp } from "@arca-sdk/core/format";
import { documentData } from "@arca-sdk/ui/lib/document-data";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import { api } from "../../convex/_generated/api";
import { StoreFrame } from "#/components/store/store-frame";
import { useStoreCart } from "#/components/store/use-store-cart";
import { orderPreview } from "#/lib/buyer-order";
import { pendingCheckoutKey } from "#/lib/store-cart";
import { syncStoreOrder } from "#/server/store";

function orderSearch(search: Record<string, unknown>) {
  return { token: typeof search.token === "string" ? search.token : "" };
}

/**
 * An order as its buyer follows it: where Mercado Pago sends them back,
 * and the link to keep. The order's secret travels in `token`; Mercado
 * Pago adds its own parameters, which the page ignores and asks its API
 * instead (see syncStoreOrder). Outside the store's layout (`$slug_`): the
 * order is found by its id and secret alone, so the link keeps working
 * after the store closes or changes its address.
 */
export const Route = createFileRoute("/store/$slug_/order/$orderId")({
  validateSearch: orderSearch,
  headers: () => ({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  }),
  head: () => ({
    meta: [{ title: "Tu pedido" }, { name: "referrer", content: "no-referrer" }],
  }),
  gcTime: 0,
  loader: async ({ context, location, params }) => {
    const client = context.serverHttpClient;
    if (!import.meta.env.SSR || !client) return null;
    // Loader dependencies and dehydrated query keys are serialized into
    // HTML. Read the secret only from this request and query Convex directly.
    const { token } = orderSearch(location.search);
    if (!token) return null;
    const result = await documentData(() =>
      client.query(api.storefront.order, { orderId: params.orderId, token }),
    );
    if (result === undefined) return null;
    return { order: result && orderPreview(result) };
  },
  component: OrderPage,
});

/** How often, and how many times, a pending order asks Mercado Pago again. */
const SYNC_INTERVAL_MS = 15_000;
const SYNC_ATTEMPTS = 8;

function OrderPage() {
  const { slug, orderId } = Route.useParams();
  const { token } = Route.useSearch();
  // A different link gets fresh payment attempts and can never inherit
  // the previous link's document, even when only the token changes.
  return (
    <OrderDetails
      key={JSON.stringify([slug, orderId, token])}
      slug={slug}
      orderId={orderId}
      token={token}
    />
  );
}

function OrderDetails({
  slug,
  orderId,
  token,
}: {
  slug: string;
  orderId: string;
  token: string;
}) {
  const hydrated = useHydrated();
  const initial = Route.useLoaderData();
  const [preview] = useState(() => (hydrated ? null : initial));
  const { clear } = useStoreCart(slug);
  const query = useQuery(
    convexQuery(
      api.storefront.order,
      import.meta.env.SSR || !token ? "skip" : { orderId, token },
    ),
  );
  const live = query.data;
  const order = live
    ? orderPreview(live)
    : query.isPending && token
      ? preview?.order
      : null;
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
  const status = live?.status;
  const { mutate: refreshPayment } = sync;
  useEffect(() => {
    if (status === "paid" && !askedPaid.current) {
      askedPaid.current = true;
      refreshPayment();
    }
    if (status !== "pending" && status !== "expired") return;
    const run = () => {
      if (attempts.current >= SYNC_ATTEMPTS) return;
      attempts.current += 1;
      refreshPayment();
    };
    run();
    const timer = setInterval(run, SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [status, refreshPayment]);

  // The cart that became this order empties once it is paid.
  useEffect(() => {
    if (status !== "paid") return;
    try {
      if (window.localStorage.getItem(pendingCheckoutKey(slug)) === orderId) {
        window.localStorage.removeItem(pendingCheckoutKey(slug));
        clear();
      }
    } catch {
      // Without storage there is nothing to clear.
    }
  }, [status, orderId, slug, clear]);

  if (query.isError && live === undefined) {
    return (
      <QueryError
        message="No se pudo consultar el pedido."
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (order === undefined) {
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
        {live && (live.status === "pending" || live.status === "expired") && (
          <div className="flex flex-wrap gap-2">
            {live.checkoutUrl && (
              <a
                href={live.checkoutUrl}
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
                refreshPayment();
              }}
            >
              {sync.isPending ? "Consultando…" : "Ya pagué, actualizar"}
            </Button>
          </div>
        )}
        {sync.isError && order.status !== "paid" && (
          <p className="text-sm text-destructive">{(sync.error as Error).message}</p>
        )}
        {live?.store?.checkoutNote && live.status === "paid" && (
          <p className="rounded-lg bg-muted p-3 text-sm whitespace-pre-line">
            {live.store.checkoutNote}
          </p>
        )}
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">
            Pedido #{order.number}
            {live && ` · ${formatTimestamp(live.createdAt)}`}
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

function OrderStatus({ order }: { order: ReturnType<typeof orderPreview> }) {
  if (order.status === "paid") {
    return (
      <Headline
        icon={<CheckCircle2 className="size-8 text-emerald-600" />}
        title={`¡Gracias, ${order.firstName}! Tu pago fue aprobado.`}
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
