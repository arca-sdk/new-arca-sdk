import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ExternalLink } from "lucide-react";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { Textarea } from "@arca-sdk/ui/components/textarea";
import { StoreOrders } from "#/components/store/store-orders";
import { api } from "../../convex/_generated/api";
import { CHECKOUT_NOTE_MAX_LENGTH, isValidStoreSlug, normalizeStoreSlug } from "#/lib/store";
import { isValidStoreDomain, normalizeStoreDomain } from "#/lib/storefront-host";
import { saveStoreSettings } from "#/server/store";

/**
 * The business's online store: its address and Mercado Pago account (only
 * an admin changes them, as with the ARCA credentials) and the orders it
 * took, which every member sees to prepare them.
 */
export const Route = createFileRoute("/_authed/_admin/online-store")({
  component: OnlineStorePage,
});

function OnlineStorePage() {
  const { orgId } = Route.useRouteContext();
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Tienda online</h1>
        <p className="text-sm text-muted-foreground">
          Tus clientes compran el catálogo desde la web y pagan con Mercado Pago. Cada pedido
          pagado entra como una venta sin factura: descuenta stock, suma en los informes y se
          puede facturar desde Comprobantes.
        </p>
      </div>
      {/* The queries need the Clerk identity on the Convex socket. */}
      <Authenticated>
        <OnlineStore key={orgId} />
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
      {store && <StoreOrders key={store._id} isAdmin={isAdmin} />}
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
        <CardTitle>
          <span className="flex flex-wrap items-center gap-2">
            {store.name}
            {store.enabled ? (
              <Badge>Abierta</Badge>
            ) : (
              <Badge variant="secondary">Cerrada</Badge>
            )}
            {store.mercadoPagoAccount?.test && <Badge variant="outline">Pagos de prueba</Badge>}
          </span>
        </CardTitle>
        <CardDescription>
          {!store.enabled
            ? "Los compradores no la ven hasta que la abras."
            : store.mercadoPagoAccount?.test
              ? "Los cobros son simulados. Los pedidos sí mueven stock y se incluyen en los informes de este negocio."
              : "Compartí este link con tus clientes."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-3">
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
        </div>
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
          mercadoPagoWebhookSecret: webhookSecret.trim() || undefined,
        },
      }),
    onSuccess: () => {
      setDomainEdited(false);
      setAccessToken("");
      setWebhookSecret("");
    },
  });

  const slugValid = isValidStoreSlug(slug);
  const domainValue = normalizeStoreDomain(domain);
  const domainValid = domainValue === "" || isValidStoreDomain(domainValue);
  const readyToOpen =
    (store?.hasMercadoPago || !!accessToken.trim()) &&
    (store?.hasWebhookSecret || !!webhookSecret.trim());
  const canSave =
    (enabled !== "yes" || readyToOpen) &&
    name.trim().length >= 2 &&
    slugValid &&
    domainValid &&
    checkoutNote.length <= CHECKOUT_NOTE_MAX_LENGTH;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{store ? "Configuración de la tienda" : "Abrir la tienda online"}</CardTitle>
        <CardDescription>
          Los pagos se cobran en tu cuenta de Mercado Pago. El access token y la clave del
          webhook se guardan cifrados.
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
                La tienda se abre en la raíz de ese dominio; la dirección de arriba sigue
                andando. Agregalo también al proyecto del POS en Vercel (Settings → Domains) y
                apuntá el DNS como indica Vercel: un registro A para el dominio raíz, o un CNAME
                para un subdominio como tienda.mitienda.com.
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
                  En Catálogo, cada producto se publica al cargarlo o con el lápiz de su fila.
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
                Se muestra al pagar y cuando el pago se aprueba. Contale cómo retira el pedido.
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
                placeholder={
                  store?.hasMercadoPago ? "Dejalo vacío para conservarlo" : "APP_USR-…"
                }
                value={accessToken}
                onChange={(event) => setAccessToken(event.target.value)}
              />
              <FieldDescription>
                {store?.mercadoPagoAccount && <>{accountNote(store.mercadoPagoAccount)} </>}
                En Mercado Pago: Tus integraciones → tu aplicación → Credenciales de producción.
                Para probar, usá las credenciales de prueba: empiezan igual, con APP_USR-, y al
                guardarlas se indica que son de prueba.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="store-webhook-secret">
                Clave secreta del webhook de Mercado Pago
                {store?.hasWebhookSecret && <Badge variant="secondary">Cargada</Badge>}
              </FieldLabel>
              <Input
                id="store-webhook-secret"
                type="password"
                autoComplete="off"
                placeholder={store?.hasWebhookSecret ? "Dejala vacía para conservarla" : ""}
                value={webhookSecret}
                onChange={(event) => setWebhookSecret(event.target.value)}
              />
              <FieldDescription>
                {store?.webhookUrl ? (
                  <>
                    En Tus integraciones → Webhooks, configurá el evento{" "}
                    <strong>Order (Mercado Pago)</strong> en el mismo ambiente que el access
                    token. Usá esta URL y pegá acá la clave que genera Mercado Pago.
                    <code className="block select-all break-all">{store.webhookUrl}</code>
                  </>
                ) : (
                  <>
                    Primero guardá la tienda cerrada para obtener la URL del webhook. Para
                    abrirla necesitás el access token y la clave del webhook de Orders.
                  </>
                )}
              </FieldDescription>
            </Field>
            {enabled === "yes" && !readyToOpen && (
              <p role="status" className="text-sm text-muted-foreground">
                {store
                  ? "Para abrir la tienda necesitás el access token y la clave del webhook."
                  : "Guardá la tienda cerrada para configurar Mercado Pago antes de abrirla."}
              </p>
            )}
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
