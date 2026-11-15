import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ExternalLink } from "lucide-react";
import { formatCents, formatTimestamp } from "@arca-sdk/core/format";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { Textarea } from "@arca-sdk/ui/components/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@arca-sdk/ui/components/alert-dialog";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import { api } from "../../convex/_generated/api";
import {
  CHECKOUT_NOTE_MAX_LENGTH,
  isValidStoreSlug,
  normalizeStoreSlug,
  webhookPath,
} from "#/lib/store";
import { isValidStoreDomain, normalizeStoreDomain } from "#/lib/storefront-host";
import { isConnectionError } from "#/lib/connection";
import { refundStorePayment, saveStoreSettings } from "#/server/store";

/**
 * The business's online store: its address and Mercado Pago account (only
 * an admin changes them, as with the ARCA credentials) and the orders it
 * took, which every member sees to prepare them.
 */
export const Route = createFileRoute("/_authed/_admin/online-store")({
  component: OnlineStorePage,
});

function OnlineStorePage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Tienda online</h1>
        <p className="text-sm text-muted-foreground">
          Tus clientes compran el catálogo desde la web y pagan con Mercado
          Pago. Cada pedido pagado entra como una venta sin factura: descuenta
          stock, suma en los informes y se puede facturar desde Comprobantes.
        </p>
      </div>
      {/* The queries need the Clerk identity on the Convex socket. */}
      <Authenticated>
        <OnlineStore />
      </Authenticated>
    </div>
  );
}

type StoreView = FunctionReturnType<typeof api.store.getStore>;

function OnlineStore() {
  const { isAdmin } = Route.useRouteContext();
  const { data: store, isPending } = useQuery(convexQuery(api.store.getStore, {}));
  if (isPending) return <p className="text-sm text-muted-foreground">Cargando…</p>;
  return (
    <>
      {store && <StoreLink store={store} />}
      {isAdmin ? (
        // Remounted when the store is first created, so the form takes its id.
        <StoreSettingsForm key={store?._id ?? "new"} store={store ?? null} />
      ) : (
        !store && (
          <p className="text-sm text-muted-foreground">
            La tienda online la abre un administrador del negocio.
          </p>
        )
      )}
      {store && <OrdersToReviewCard />}
      {store && <OrdersCard />}
    </>
  );
}

/**
 * Where buyers find the store: its own domain once it has one. A
 * `.localhost` domain is a local test, served by this same dev server.
 */
function storeUrl(store: { slug: string; domain?: string }): string {
  if (!store.domain) return `${window.location.origin}/store/${store.slug}`;
  if (store.domain.endsWith(".localhost")) {
    const port = window.location.port ? `:${window.location.port}` : "";
    return `${window.location.protocol}//${store.domain}${port}`;
  }
  return `https://${store.domain}`;
}

type MercadoPagoAccountView = NonNullable<StoreView>["mercadoPagoAccount"];

/**
 * What the token's badge says: whether it is a test or a production one, or
 * only that it is set when it was saved before the account was recorded.
 */
function tokenBadgeLabel(account: MercadoPagoAccountView): string {
  if (!account) return "Cargado";
  return account.test ? "Cuenta de prueba" : "Producción";
}

function accountNote(account: NonNullable<MercadoPagoAccountView>): string {
  const nickname = account.nickname ? ` (${account.nickname})` : "";
  return account.test
    ? `Es de una cuenta de prueba${nickname}: los pagos son simulados y no se cobra dinero.`
    : `Es de una cuenta de producción${nickname}: los pagos son reales.`;
}

function StoreLink({ store }: { store: NonNullable<StoreView> }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {store.name}
          {store.enabled ? (
            <Badge>Abierta</Badge>
          ) : (
            <Badge variant="secondary">Cerrada</Badge>
          )}
          {store.mercadoPagoAccount?.test && (
            <Badge variant="outline">Pagos de prueba</Badge>
          )}
        </CardTitle>
        <CardDescription>
          {!store.enabled
            ? "Los compradores no la ven hasta que la abras."
            : store.mercadoPagoAccount?.test
              ? "Cobra con una cuenta de prueba de Mercado Pago, así que los pagos son simulados. Para cobrar de verdad, cargá el access token de producción."
              : "Compartí este link con tus clientes."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <code className="rounded bg-muted px-2 py-1 text-sm break-all">
          {storeUrl(store)}
        </code>
        {store.enabled && (
          <a
            href={storeUrl(store)}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ExternalLink />
            Ver la tienda
          </a>
        )}
      </CardContent>
    </Card>
  );
}

const enabledItems = [
  { value: "yes", label: "Abierta: los compradores pueden pedir" },
  { value: "no", label: "Cerrada" },
];

const catalogItems = [
  { value: "published", label: "Solo los productos publicados" },
  { value: "all", label: "Todo el catálogo con precio" },
];

function ChoiceSelect({
  id,
  items,
  value,
  onChange,
}: {
  id: string;
  items: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select items={items} value={value} onValueChange={(next) => onChange(next as string)}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function StoreSettingsForm({ store }: { store: StoreView }) {
  const [name, setName] = useState(store?.name ?? "");
  const [slug, setSlug] = useState(store?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(store !== null);
  const [enabled, setEnabled] = useState(store?.enabled ? "yes" : "no");
  const [catalog, setCatalog] = useState<string>(store?.catalog ?? "published");
  const [checkoutNote, setCheckoutNote] = useState(store?.checkoutNote ?? "");
  const [domain, setDomain] = useState(store?.domain ?? "");
  // Only an edited field sends the domain: an untouched one keeps what is
  // stored, even a domain another admin set after this form opened.
  const [domainEdited, setDomainEdited] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [removeWebhookSecret, setRemoveWebhookSecret] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      saveStoreSettings({
        data: {
          slug,
          name,
          enabled: enabled === "yes",
          catalog: catalog as "published" | "all",
          checkoutNote: checkoutNote.trim() || undefined,
          domain: !domainEdited ? undefined : domainValue !== "" ? domainValue : null,
          mercadoPagoAccessToken: accessToken.trim() || undefined,
          mercadoPagoWebhookSecret: removeWebhookSecret
            ? null
            : webhookSecret.trim() || undefined,
        },
      }),
    onSuccess: () => {
      setDomainEdited(false);
      setAccessToken("");
      setWebhookSecret("");
      setRemoveWebhookSecret(false);
    },
  });

  const slugValid = isValidStoreSlug(slug);
  const domainValue = normalizeStoreDomain(domain);
  const domainValid = domainValue === "" || isValidStoreDomain(domainValue);
  const canSave =
    name.trim().length >= 2 &&
    slugValid &&
    domainValid &&
    checkoutNote.length <= CHECKOUT_NOTE_MAX_LENGTH;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{store ? "Configuración de la tienda" : "Abrir la tienda online"}</CardTitle>
        <CardDescription>
          Los pagos se cobran en tu cuenta de Mercado Pago. El access token se
          guarda cifrado y no se vuelve a mostrar.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave && !save.isPending) save.mutate();
          }}
        >
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="store-name">Nombre</FieldLabel>
                <Input
                  id="store-name"
                  value={name}
                  maxLength={60}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (!slugEdited) setSlug(normalizeStoreSlug(event.target.value));
                  }}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="store-slug">Dirección</FieldLabel>
                <Input
                  id="store-slug"
                  value={slug}
                  maxLength={40}
                  aria-invalid={slug !== "" && !slugValid}
                  onChange={(event) => {
                    setSlugEdited(true);
                    setSlug(event.target.value.toLowerCase());
                  }}
                  onBlur={() => setSlug(normalizeStoreSlug(slug))}
                />
                <FieldDescription>
                  {slug ? `/store/${slug}` : "Letras minúsculas, números y guiones."}
                </FieldDescription>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="store-domain">Dominio propio (opcional)</FieldLabel>
              <Input
                id="store-domain"
                value={domain}
                placeholder="mitienda.com"
                aria-invalid={!domainValid}
                onChange={(event) => {
                  setDomainEdited(true);
                  setDomain(event.target.value);
                }}
                onBlur={() => setDomain(normalizeStoreDomain(domain))}
              />
              <FieldDescription>
                La tienda se abre en la raíz de ese dominio; la dirección de
                arriba sigue andando. Agregalo también al proyecto del POS en
                Vercel (Settings → Domains) y apuntá el DNS como indica
                Vercel: un registro A para el dominio raíz, o un CNAME para
                un subdominio como tienda.mitienda.com.
              </FieldDescription>
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="store-enabled">Estado</FieldLabel>
                <ChoiceSelect
                  id="store-enabled"
                  items={enabledItems}
                  value={enabled}
                  onChange={setEnabled}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="store-catalog">Productos a la venta</FieldLabel>
                <ChoiceSelect
                  id="store-catalog"
                  items={catalogItems}
                  value={catalog}
                  onChange={setCatalog}
                />
                <FieldDescription>
                  En Catálogo, cada producto se publica al cargarlo o con el
                  lápiz de su fila.
                </FieldDescription>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="store-note">Texto para el comprador</FieldLabel>
              <Textarea
                id="store-note"
                value={checkoutNote}
                maxLength={CHECKOUT_NOTE_MAX_LENGTH}
                placeholder="Retirás tu pedido en Av. Siempreviva 742, de lunes a sábado de 9 a 20."
                onChange={(event) => setCheckoutNote(event.target.value)}
              />
              <FieldDescription>
                Se muestra al pagar y cuando el pago se aprueba. Contale cómo
                retira el pedido.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="store-token">
                Access token de Mercado Pago
                {store?.hasMercadoPago && (
                  <Badge variant={store.mercadoPagoAccount?.test ? "outline" : "secondary"}>
                    {tokenBadgeLabel(store.mercadoPagoAccount)}
                  </Badge>
                )}
              </FieldLabel>
              <Input
                id="store-token"
                type="password"
                autoComplete="off"
                placeholder={store?.hasMercadoPago ? "Dejalo vacío para conservarlo" : "APP_USR-…"}
                value={accessToken}
                onChange={(event) => setAccessToken(event.target.value)}
              />
              <FieldDescription>
                {store?.mercadoPagoAccount && (
                  <>{accountNote(store.mercadoPagoAccount)} </>
                )}
                En Mercado Pago: Tus integraciones → tu aplicación →
                Credenciales de producción. Para probar, usá las credenciales
                de prueba: empiezan igual, con APP_USR-, y al guardarlas se
                indica que son de prueba.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="store-webhook-secret">
                Clave secreta de webhooks (opcional)
                {store?.hasWebhookSecret && <Badge variant="secondary">Cargada</Badge>}
              </FieldLabel>
              <Input
                id="store-webhook-secret"
                type="password"
                autoComplete="off"
                disabled={removeWebhookSecret}
                placeholder={store?.hasWebhookSecret ? "Dejala vacía para conservarla" : ""}
                value={webhookSecret}
                onChange={(event) => setWebhookSecret(event.target.value)}
              />
              <FieldDescription>
                Con ella se rechazan los avisos de pago con una firma que no
                coincide. Cada aviso se verifica igual con Mercado Pago antes
                de registrar el pago.
                {store && (
                  <>
                    {" "}
                    URL de webhooks:{" "}
                    <code className="break-all">
                      {window.location.origin}
                      {webhookPath(store._id)}
                    </code>
                  </>
                )}
              </FieldDescription>
              {store?.hasWebhookSecret && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={removeWebhookSecret}
                    onChange={(event) => setRemoveWebhookSecret(event.target.checked)}
                  />
                  Quitar la clave guardada
                </label>
              )}
            </Field>
            {save.isError && (
              <p className="text-sm text-destructive">{(save.error as Error).message}</p>
            )}
            {save.isSuccess && <p className="text-sm text-muted-foreground">Guardado.</p>}
            <Button type="submit" className="self-start" disabled={!canSave || save.isPending}>
              {save.isPending ? "Guardando…" : store ? "Guardar" : "Crear la tienda"}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

type OrderRow = FunctionReturnType<typeof api.store.listOrders>[number];
type OrderPayment = OrderRow["unmatchedPayments"][number];

/** Whether a payment is the one that paid its order. */
function isPayingPayment(order: OrderRow, payment: OrderPayment): boolean {
  return order.status === "paid" && order.payment?.id === payment.id;
}

/** What the business still holds of a payment, after any partial refund. */
function refundableCents(payment: OrderPayment): number {
  return payment.amountCents - (payment.refundedCents ?? 0);
}

/**
 * Where an order's payment stands, in the store page's words, and whether
 * the note asks the business to act (shown as a warning).
 */
function paymentNote(order: OrderRow): { text: string; warning: boolean } | undefined {
  const payment = order.payment;
  if (!payment) return undefined;
  if (order.status === "paid") {
    if (order.refundedAt !== undefined) {
      const what = payment.status === "charged_back" ? "Contracargo" : "Pago devuelto";
      if (order.saleReturn) {
        return {
          text: order.saleReturn.restocked
            ? `${what}: la venta quedó devuelta en Comprobantes y los productos volvieron al stock.`
            : `${what}: la venta quedó devuelta en Comprobantes, sin tocar el stock.`,
          warning: false,
        };
      }
      if (order.refundMissing === "credit_note") {
        return {
          text: `${what}: la venta tiene factura, así que hacé la nota de crédito desde Comprobantes.`,
          warning: true,
        };
      }
      if (order.refundMissing === "pending_invoice") {
        return {
          text: `${what}: la factura de la venta todavía espera la respuesta de ARCA. Cuando llegue, hacé la nota de crédito o la devolución desde Comprobantes.`,
          warning: true,
        };
      }
      if (order.refundMissing === "return") {
        return {
          text: `${what}: registrá la devolución de la venta desde Comprobantes.`,
          warning: true,
        };
      }
      return { text: `${what}.`, warning: false };
    }
    if (payment.status === "refunded") return { text: "Pago devuelto", warning: true };
    if (payment.status === "charged_back") return { text: "Contracargo", warning: true };
    if (payment.status === "in_mediation") {
      return { text: "El comprador abrió un reclamo en Mercado Pago", warning: true };
    }
    if (payment.refundedCents) {
      return order.saleGivenBack
        ? {
            text: `Mercado Pago devolvió ${formatCents(payment.refundedCents)} de este pago.`,
            warning: false,
          }
        : {
            text: `Mercado Pago devolvió ${formatCents(payment.refundedCents)} de este pago: si corresponde, registrá la devolución de esos productos desde Comprobantes.`,
            warning: true,
          };
    }
    if (order.saleGivenBack) {
      return {
        text: "Parte de la venta ya se devolvió desde Comprobantes: lo que falte se devuelve desde Mercado Pago.",
        warning: false,
      };
    }
    return undefined;
  }
  // Set aside since it did not pay the order: its own note says where it stands.
  if (order.unmatchedPayments.some((entry) => entry.id === payment.id)) return undefined;
  if (payment.status === "approved") {
    return {
      text: `Pago aprobado por ${formatCents(payment.amountCents)}, distinto del total: revisalo en Mercado Pago`,
      warning: true,
    };
  }
  if (payment.status === "rejected") return { text: "Pago rechazado", warning: true };
  if (payment.status === "in_process" || payment.status === "pending") {
    return { text: "Pago en proceso", warning: true };
  }
  return { text: `Pago ${payment.status}`, warning: true };
}

/** An amount in pesos, or with its currency when Mercado Pago charged another. */
function formatPaymentCents(cents: number, currency: string): string {
  const amount = formatCents(cents);
  return currency === "ARS" ? amount : `${amount} ${currency}`;
}

function paymentAmount(payment: OrderPayment): string {
  return formatPaymentCents(payment.amountCents, payment.currency);
}

/**
 * Why Mercado Pago holds money of an order that the order did not take: a
 * second payment once it was paid, or a payment for another amount than
 * its total. The operation number is how Mercado Pago's activity finds it.
 */
function unmatchedPaymentNote(order: OrderRow, payment: OrderPayment): string {
  const operation = `operación ${payment.id}`;
  if (payment.status === "refunded") {
    return `Cobro de ${paymentAmount(payment)} devuelto (${operation}).`;
  }
  if (payment.status === "charged_back") {
    return `Cobro de ${paymentAmount(payment)} con contracargo (${operation}).`;
  }
  if (payment.status !== "approved") {
    return `Cobro de ${paymentAmount(payment)}: ${payment.status} (${operation}).`;
  }
  return order.status === "paid"
    ? `El comprador pagó dos veces: Mercado Pago cobró otros ${paymentAmount(payment)} (${operation}). Devolvé ese cobro.`
    : `Mercado Pago cobró ${paymentAmount(payment)} (${operation}), distinto del total, y el pedido no se dio por pagado. Revisalo con el comprador o devolvé el cobro.`;
}

function StatusBadge({ status }: { status: OrderRow["status"] }) {
  if (status === "paid") return <Badge>Pagado</Badge>;
  if (status === "expired") return <Badge variant="outline">Vencido</Badge>;
  return <Badge variant="secondary">Esperando pago</Badge>;
}

const warningText = "text-sm text-amber-700 dark:text-amber-400";

/**
 * Confirms giving a payment back to the buyer through Mercado Pago. For
 * the payment that paid the order its sale is given back too, so the
 * dialog asks whether the units go back to stock, unless the sale has a
 * factura: then only a nota de crédito gives it back, and the dialog says
 * so.
 */
function RefundDialog({
  order,
  payment,
  onClose,
}: {
  order: OrderRow;
  payment: OrderPayment;
  onClose: () => void;
}) {
  const paying = isPayingPayment(order, payment);
  const [restock, setRestock] = useState(true);
  const operation = useOperationId([payment.id, restock]);
  const refund = useMutation({
    mutationFn: () =>
      refundStorePayment({
        data: {
          orderId: order._id,
          paymentId: payment.id,
          restock: paying && !order.saleInvoiced && restock,
          operationId: operation.acquire(),
        },
      }),
    onSuccess: () => {
      operation.clear();
      onClose();
    },
    // Mercado Pago answered (a refusal): a new attempt gets a new key. A
    // lost response keeps it, so the retry finds the refund already made.
    onError: (error) => {
      if (!isConnectionError(error)) operation.clear();
    },
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !refund.isPending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            ¿Devolverle {formatPaymentCents(refundableCents(payment), payment.currency)} a{" "}
            {order.buyer.name}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Mercado Pago le devuelve el pago (operación {payment.id}) desde tu
            cuenta. No se puede deshacer.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {paying &&
          (order.saleInvoiced ? (
            <p className="text-sm">
              La venta del pedido tiene factura: después hacé la nota de crédito
              desde Comprobantes para darla de baja.
            </p>
          ) : (
            <div className="flex flex-col gap-3 text-sm">
              <p>La venta del pedido queda devuelta en Comprobantes y sale de los informes.</p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={restock}
                  disabled={refund.isPending}
                  onChange={(event) => setRestock(event.target.checked)}
                />
                <span>
                  Los productos vuelven al stock
                  <span className="block text-xs text-muted-foreground">
                    Desmarcalo si el comprador ya los retiró y no los devolvió.
                  </span>
                </span>
              </label>
            </div>
          ))}
        {refund.isError && (
          <p className="text-sm text-destructive">{(refund.error as Error).message}</p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={refund.isPending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={refund.isPending}
            onClick={() => refund.mutate()}
          >
            {refund.isPending ? "Devolviendo…" : "Devolver el pago"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function OrderItem({ order }: { order: OrderRow }) {
  const { isAdmin } = Route.useRouteContext();
  // The id, not the payment: the dialog shows the payment as the live order
  // has it now (a partial refund may land while it is open), and closes if
  // it is no longer there to refund.
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const refunding = [order.payment, ...order.unmatchedPayments].find(
    (entry) => entry !== undefined && entry.id === refundingId && entry.status === "approved",
  );
  const note = paymentNote(order);
  const payment = order.payment;
  const canRefundSale =
    isAdmin &&
    order.status === "paid" &&
    order.refundedAt === undefined &&
    !order.saleGivenBack &&
    payment?.status === "approved";
  return (
    <li className="flex flex-col gap-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-medium">#{order._id.slice(-6).toUpperCase()}</span>
          <StatusBadge status={order.status} />
          <span className="text-sm text-muted-foreground">
            {formatTimestamp(order.createdAt)}
          </span>
        </div>
        <span className="font-semibold tabular-nums">{formatCents(order.totalCents)}</span>
      </div>
      <div className="text-sm">
        {order.buyer.name} ·{" "}
        <a className="underline-offset-4 hover:underline" href={`mailto:${order.buyer.email}`}>
          {order.buyer.email}
        </a>{" "}
        ·{" "}
        <a className="underline-offset-4 hover:underline" href={`tel:${order.buyer.phone}`}>
          {order.buyer.phone}
        </a>
      </div>
      <ul className="text-sm text-muted-foreground">
        {order.items.map((item, index) => (
          <li key={index} className="flex justify-between gap-4">
            <span>
              {item.quantity} × {item.name}
            </span>
            <span className="tabular-nums">{formatCents(item.totalCents)}</span>
          </li>
        ))}
      </ul>
      {note && (
        <p className={note.warning ? warningText : "text-sm text-muted-foreground"}>
          {note.text}
        </p>
      )}
      {order.unmatchedPayments.map((entry) => (
        <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2">
          <p
            className={
              entry.status === "approved" ? warningText : "text-sm text-muted-foreground"
            }
          >
            {unmatchedPaymentNote(order, entry)}
          </p>
          {isAdmin && entry.status === "approved" && (
            <Button variant="outline" size="sm" onClick={() => setRefundingId(entry.id)}>
              Devolver
            </Button>
          )}
        </div>
      ))}
      {canRefundSale && payment && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => setRefundingId(payment.id)}
        >
          Devolver el pago
        </Button>
      )}
      {refunding && (
        <RefundDialog order={order} payment={refunding} onClose={() => setRefundingId(null)} />
      )}
    </li>
  );
}

/** How many orders to review the card loads at a time. */
const REVIEW_PAGE_SIZE = 20;

/**
 * The orders where Mercado Pago took money that did not pay them, above
 * the latest orders and however old: the buyer is owed it, or the business
 * has to find out why. An order leaves the list once those payments are
 * refunded. Oldest first, with the rest a "Cargar más" away.
 */
function OrdersToReviewCard() {
  const toReview = usePaginatedQuery(
    api.store.listOrdersToReview,
    {},
    { initialNumItems: REVIEW_PAGE_SIZE },
  );
  const orders = toReview.results;
  if (orders.length === 0) return null;
  return (
    <Card className="ring-amber-500/50">
      <CardHeader>
        <CardTitle>Cobros para revisar</CardTitle>
        <CardDescription>
          Mercado Pago cobró en estos pedidos más de lo que corresponde. Cuando
          devuelvas el cobro, el pedido sale de esta lista.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col divide-y">
            {orders.map((order) => (
              <OrderItem key={order._id} order={order} />
            ))}
          </ul>
          {toReview.status === "CanLoadMore" && (
            <div>
              <Button variant="outline" onClick={() => toReview.loadMore(REVIEW_PAGE_SIZE)}>
                Cargar más
              </Button>
            </div>
          )}
          {toReview.status === "LoadingMore" && (
            <p className="text-sm text-muted-foreground">Cargando…</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function OrdersCard() {
  const { data: orders } = useQuery(convexQuery(api.store.listOrders, {}));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pedidos</CardTitle>
        <CardDescription>
          Los últimos pedidos de la tienda, el más reciente primero. Se
          actualizan solos cuando llega un pago.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!orders ? (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        ) : orders.length === 0 ? (
          <p className="text-sm text-muted-foreground">Todavía no hay pedidos.</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {orders.map((order) => (
              <OrderItem key={order._id} order={order} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
