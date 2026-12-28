import { track } from "@arca-sdk/telemetry/posthog";
import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useHydrated, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexAction } from "@convex-dev/react-query";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { formatCents, formatTimestamp } from "@arca-sdk/core/format";
import { documentData } from "@arca-sdk/ui/lib/document-data";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import { api } from "../../convex/_generated/api";
import { StoreFrame } from "#/components/store/store-frame";
import { useStoreCart } from "#/components/store/use-store-cart";
import { orderPreview } from "#/lib/buyer-order";
import { checkoutTokenForCart, pendingCheckoutKey } from "#/lib/store-cart";
import { isCheckoutId } from "#/lib/store-payments";
import { ConvexError } from "convex/values";

type Search = { token: string; pay?: true; order_id?: string };

function orderSearch(search: Record<string, unknown>): Search {
  return {
    token: typeof search.token === "string" ? search.token : "",
    ...(search.pay === true ? { pay: true } : {}),
    ...(typeof search.order_id === "string" && isCheckoutId(search.order_id)
      ? { order_id: search.order_id }
      : {}),
  };
}

/**
 * An order as its buyer follows it: where Mercado Pago sends them back,
 * and the link to keep. The order's secret travels in `token`; Mercado
 * Pago adds an order_id, which only identifies a checkout to look up
 * (storePayments.sync). Outside the store's layout (`$slug_`): the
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
    meta: [
      { title: "Tu pedido" },
      { name: "referrer", content: "no-referrer" },
      { name: "robots", content: "noindex, nofollow" },
    ],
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
  const { clear, lines } = useStoreCart(slug);
  const navigate = useNavigate();
  const { pay, order_id: checkoutId } = Route.useSearch();
  const checkout = useConvexAction(api.storePayments.checkout);
  const syncOrder = useConvexAction(api.storePayments.sync);
  const query = useQuery(
    convexQuery(
      api.storefront.order,
      import.meta.env.SSR || !token ? "skip" : { orderId, token },
    ),
  );
  const live = query.data;
  const order = live ? orderPreview(live) : query.isPending && token ? preview?.order : null;
  const sync = useMutation({
    mutationFn: () => syncOrder({ orderId, token, checkoutId }),
  });
  const opening = useMutation({
    mutationFn: () => checkout({ orderId, token }),
    onSuccess: (url) => {
      track("store_checkout_opened");
      window.location.assign(url);
    },
  });

  // Remove the one-shot request before redirecting. A reload or Back from
  // Mercado Pago should show the order, without automatically paying again.
  const started = useRef(false);
  const { mutate: openCheckout } = opening;
  useEffect(() => {
    if (!pay || !live || started.current) return;
    started.current = true;
    void navigate({
      to: "/store/$slug/order/$orderId",
      params: { slug, orderId },
      search: { token },
      replace: true,
    }).then(() => {
      if (live.canPay) openCheckout();
    });
  }, [pay, live, navigate, slug, orderId, token, openCheckout]);

  // A live query handles webhooks. Also check a returned or revisited
  // checkout directly, with a bounded polling window for slow approvals.
  const { mutate: refreshPayment } = sync;
  const state = live?.state;
  const hasCheckout = live?.hasCheckout;
  useEffect(() => {
    if (pay || !hasCheckout || state === "refunded" || state === "charged_back") return;
    refreshPayment();
    if (state !== "unpaid" && state !== "processing" && state !== "refunding") return;
    let remaining = SYNC_ATTEMPTS - 1;
    const timer = setInterval(() => {
      refreshPayment();
      if (--remaining === 0) clearInterval(timer);
    }, SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [pay, hasCheckout, state, checkoutId, refreshPayment]);

  useEffect(() => {
    if (state !== "paid") return;
    try {
      const key = pendingCheckoutKey(slug);
      if (checkoutTokenForCart(window.sessionStorage.getItem(key), lines) === token) {
        window.sessionStorage.removeItem(key);
        clear();
      }
    } catch {
      // Without storage there is nothing to clear.
    }
  }, [state, token, slug, clear, lines]);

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
      <p className="py-12 text-center text-sm text-muted-foreground">Cargando el pedido…</p>
    );
  }
  if (!order) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
        <h1 className="text-lg font-semibold">No encontramos el pedido</h1>
        <p className="text-sm text-muted-foreground">Revisá que el link esté completo.</p>
      </div>
    );
  }

  const storeSlug = order.store?.slug ?? slug;
  return (
    <StoreFrame slug={storeSlug} name={order.store?.name ?? "Tu pedido"} showCart={false}>
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <OrderStatus order={order} />
        {live?.canPay && (
          <p className="text-sm text-muted-foreground">
            Reservamos los productos hasta el {formatTimestamp(live.expiresAt)}.
          </p>
        )}
        {live &&
          (live.canPay ||
            (live.hasCheckout &&
              state !== "paid" &&
              state !== "refunded" &&
              state !== "charged_back")) && (
            <div className="flex flex-wrap gap-2">
              {live.canPay && (
                <Button
                  size="lg"
                  disabled={pay || opening.isPending || sync.isPending}
                  onClick={() => openCheckout()}
                >
                  {pay || opening.isPending
                    ? "Abriendo Mercado Pago…"
                    : state === "rejected"
                      ? "Reintentar el pago"
                      : "Pagar con Mercado Pago"}
                </Button>
              )}
              {live.hasCheckout && (
                <Button
                  variant="outline"
                  size="lg"
                  disabled={sync.isPending || opening.isPending}
                  onClick={() => refreshPayment()}
                >
                  {sync.isPending ? "Consultando…" : "Actualizar pago"}
                </Button>
              )}
            </div>
          )}
        {opening.isError && live?.canPay && (
          <p role="alert" className="text-sm text-destructive">
            {opening.error instanceof ConvexError && typeof opening.error.data === "string"
              ? opening.error.data
              : "Tu pedido quedó guardado. No pudimos abrir Mercado Pago. Volvé a intentar en unos minutos."}
          </p>
        )}
        {sync.isError && state !== "paid" && (
          <p role="alert" className="text-sm text-destructive">
            No pudimos consultar Mercado Pago. Volvé a consultar en unos minutos.
          </p>
        )}
        {live?.store?.checkoutNote && state === "paid" && !live.pickedUp && (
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
  const wait = <Clock className="size-8 text-muted-foreground" />;
  const closed = <XCircle className="size-8 text-muted-foreground" />;
  const ok = <CheckCircle2 className="size-8 text-primary" />;
  switch (order.state) {
    case "paid":
      return order.pickedUp ? (
        <Headline icon={ok} title="Pedido entregado" text="¡Gracias por tu compra!" />
      ) : (
        <Headline
          icon={ok}
          title={`¡Gracias, ${order.firstName}! Tu pago fue aprobado.`}
          text="La tienda ya tiene tu pedido."
        />
      );
    case "refunded":
      return (
        <Headline
          icon={closed}
          title="Te devolvimos el pago"
          text="Consultá el detalle de la devolución en Mercado Pago."
        />
      );
    case "charged_back":
      return (
        <Headline
          icon={closed}
          title="El pago tuvo un contracargo"
          text="Comunicate con la tienda para revisar el pedido."
        />
      );
    case "refunding":
      return (
        <Headline
          icon={wait}
          title="Devolución en curso"
          text="Estamos esperando que Mercado Pago confirme la devolución."
        />
      );
    case "review":
      return (
        <Headline
          icon={wait}
          title="Estamos revisando tu pago"
          text="No vuelvas a pagar. Comunicate con la tienda antes de retirar el pedido."
        />
      );
    case "processing":
      return (
        <Headline
          icon={wait}
          title="Tu pago está en proceso"
          text="Mercado Pago nos avisa apenas se acredite. No vuelvas a pagar."
        />
      );
    case "cancelled":
      return (
        <Headline
          icon={closed}
          title="Pedido cancelado"
          text="Si tenés dudas, comunicate con la tienda."
        />
      );
    case "expired":
      return (
        <Headline
          icon={closed}
          title="Venció la reserva"
          text="Si ya pagaste, consultá el estado del pago antes de hacer otro pedido."
        />
      );
    case "rejected":
      return (
        <Headline
          icon={closed}
          title="El pago no se aprobó"
          text="Podés reintentarlo con otro medio de pago."
        />
      );
    case "unpaid":
      return (
        <Headline
          icon={wait}
          title="Falta pagar el pedido"
          text="Si ya pagaste, esperá unos segundos. Esta página se actualiza sola."
        />
      );
  }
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
