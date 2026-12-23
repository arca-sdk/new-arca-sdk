import { useLayoutEffect, useRef } from "react";
import { useAuth } from "@clerk/tanstack-react-start";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import { useConvexAction } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatArs, formatIsoDate, toIsoDate } from "@arca-sdk/core/format";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { api } from "../../convex/_generated/api";
import { requestErrorMessage } from "#/lib/connection.ts";
import {
  SUBSCRIPTION_PRICE_ARS,
  subscriptionAccess,
  type SubscriptionAccess,
} from "#/lib/subscription.ts";
import { useSubscription } from "#/lib/use-subscription.ts";

export const Route = createFileRoute("/_authed/_admin/billing")({
  component: BillingPage,
});

const day = (timestamp: number) => formatIsoDate(toIsoDate(timestamp));

type BillingStatus = FunctionReturnType<typeof api.billing.status>;
type RebillAccess = Exclude<SubscriptionAccess, { reason: "complimentary" }>;

/** Show the subscription status and only suggest actions the viewer can take. */
function describe(
  access: RebillAccess,
  { isAdmin, canChangeCard, nextChargeDate, state }: BillingStatus,
): string {
  switch (access.reason) {
    case "trial":
      if (state?.status === "past_due" && state.paidThrough === undefined) {
        return `No pudimos cobrar el primer pago. Tu prueba gratis termina el ${day(access.until)}. Para seguir vendiendo después de esa fecha, necesitás completar el pago.`;
      }
      return `Estás usando la prueba gratis, que termina el ${day(access.until)}.`;
    case "active":
      return nextChargeDate === undefined
        ? "La suscripción está al día."
        : `La suscripción está al día. El próximo cobro es el ${day(nextChargeDate)}.`;
    case "grace":
      return `Todavía no se confirmó la renovación. La caja sigue funcionando hasta el ${day(access.until)}. Después se bloquea hasta que entre el pago.`;
    case "cancelled_paid":
      return `La suscripción está cancelada. La caja sigue funcionando hasta el ${day(access.until)}, que ya estaba pago.`;
    case "trial_ended":
      if (!isAdmin) return "La prueba gratis terminó.";
      return "La prueba gratis terminó. Suscribite para seguir usando la caja.";
    case "unpaid":
      if (!isAdmin) return "La suscripción está impaga.";
      return canChangeCard
        ? "La suscripción está impaga. Cambiá la tarjeta para seguir usando la caja."
        : "La suscripción está impaga. Suscribite de nuevo para seguir usando la caja.";
    case "cancelled":
      if (!isAdmin) return "La suscripción está cancelada.";
      return "La suscripción está cancelada. Suscribite de nuevo para seguir usando la caja.";
  }
}

/**
 * Rebill's pages open in another tab, and in the desktop app in the system
 * browser (the window only leaves the POS for its sign-in hosts), so the POS
 * stays where it was. Nothing waits for that tab to come back: the page is
 * subscribed to the business's row and changes when Rebill's notification
 * lands.
 *
 * The URL only exists once Convex has asked Rebill for it, and a browser
 * blocks a tab opened that long after the click. So the tab is opened empty
 * during the click and sent to Rebill when the URL arrives. The desktop
 * window refuses that empty tab (it only hands https links to the system
 * browser) and returns null, which leaves the direct open below, the one
 * that works there; a browser that blocked even the empty tab ends up in the
 * same place, and the link shown afterwards covers it if that is blocked too.
 */
function openPlaceholderTab(): Window | null {
  const tab = window.open("", "_blank");
  // The tab will hold a page of another site: it must not reach back here.
  if (tab) tab.opener = null;
  return tab;
}

function sendToRebill(tab: Window | null, url: string) {
  if (tab && !tab.closed) {
    tab.location.href = url;
  } else {
    window.open(url, "_blank", "noopener");
  }
}

function BillingPage() {
  // Clerk can switch the active business without leaving this route.
  const { orgId } = useAuth();
  return (
    <Authenticated>
      {orgId ? <Billing key={orgId} /> : null}
    </Authenticated>
  );
}

function Billing() {
  const { data, access, error, refetch } = useSubscription();

  if (error) {
    return (
      <QueryError
        message="No se pudo cargar la suscripción"
        error={error}
        describe={requestErrorMessage}
        onRetry={() => void refetch()}
      />
    );
  }
  // TrialStart in the parent layout shows progress and retry until a row exists.
  if (data?.state === null) return null;
  if (!data || !access) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  if (access.reason === "complimentary") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Suscripción gratuita</CardTitle>
          <CardDescription>
            Este negocio puede usar la caja sin cargo y sin fecha de vencimiento.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return <RebillBilling data={data} access={access} />;
}

function RebillBilling({ data, access }: { data: BillingStatus; access: RebillAccess }) {
  // The action can distinguish a business rejection from a provider failure
  // before Convex turns both into the same client-side error.
  const meta = { reportedByConvex: true };
  const createCheckout = useConvexAction(api.billing.createCheckout);
  const subscribe = useMutation({ meta, mutationFn: () => createCheckout({}) });
  const createCardChange = useConvexAction(api.billing.createCardChange);
  const changeCard = useMutation({ meta, mutationFn: () => createCardChange({}) });
  const rebillUrl = subscribe.data ?? changeCard.data;
  const cancelSubscription = useConvexAction(api.billing.cancel);
  const cancel = useMutation({ meta, mutationFn: () => cancelSubscription({}) });
  // One at a time: they act on the same subscription, and a card-change
  // page for one that was cancelled meanwhile leads nowhere.
  const busy = subscribe.isPending || changeCard.isPending || cancel.isPending;
  // Each keeps its own error, so the one of an earlier action would still be
  // on screen after a different one went well; and the link of an earlier
  // Rebill page must not outlive the action that replaced it.
  const clearActionState = () => {
    subscribe.reset();
    changeCard.reset();
    cancel.reset();
  };

  // Track the request even when the desktop app gives us no placeholder tab.
  const pending = useRef<{ tab: Window | null } | null>(null);
  useLayoutEffect(() => () => {
    pending.current?.tab?.close();
    pending.current = null;
  }, []);

  function openRebill(action: typeof subscribe) {
    clearActionState();
    const request = { tab: openPlaceholderTab() };
    pending.current = request;
    action.mutate(undefined, {
      onSettled(url) {
        if (pending.current !== request) return;
        pending.current = null;
        if (url) sendToRebill(request.tab, url);
        else request.tab?.close();
      },
    });
  }

  // Whoever is not being charged (any more) can subscribe: a trial, and a
  // subscription Rebill gave up on or that was cancelled. A card that is
  // only failing is fixed by replacing it, not by subscribing twice.
  const canSubscribe = data.state?.status !== "active" && !data.canChangeCard;
  const canCancel = data.state?.status === "active" || data.canChangeCard;
  const failure = subscribe.error ?? changeCard.error ?? cancel.error;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Suscripción</CardTitle>
        <CardDescription>
          {formatArs(SUBSCRIPTION_PRICE_ARS)} por mes por negocio, con tarjeta
          de crédito o débito. El cobro lo hace Rebill.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <p>{describe(access, data)}</p>
        {data.cardLast4 ? (
          <p className="text-muted-foreground">
            Tarjeta terminada en {data.cardLast4}.
          </p>
        ) : null}
        {data.isAdmin ? (
          <div className="flex flex-wrap gap-2">
            {canSubscribe ? (
              <Button
                onClick={() => openRebill(subscribe)}
                disabled={busy}
              >
                {subscribe.isPending ? "Abriendo Rebill…" : "Suscribirme"}
              </Button>
            ) : null}
            {data.canChangeCard ? (
              <Button
                variant="outline"
                onClick={() => openRebill(changeCard)}
                disabled={busy}
              >
                Cambiar la tarjeta
              </Button>
            ) : null}
            {canCancel ? (
              <Button
                variant="ghost"
                onClick={() => {
                  const now = Date.now();
                  const losesGrace =
                    data.state &&
                    subscriptionAccess(data.state, now).reason === "grace" &&
                    (data.state.paidThrough ?? 0) <= now;
                  const message = losesGrace
                    ? "¿Cancelar la suscripción? El período de gracia termina ahora y la caja deja de aceptar ventas de inmediato."
                    : "¿Cancelar la suscripción? Conservás los días de prueba y los días ya pagos. No se vuelve a cobrar.";
                  if (window.confirm(message)) {
                    clearActionState();
                    cancel.mutate();
                  }
                }}
                disabled={busy}
              >
                Cancelar la suscripción
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-muted-foreground">
            La suscripción la maneja un administrador del negocio.
          </p>
        )}
        {rebillUrl ? (
          <p className="text-muted-foreground">
            Rebill se abrió en otra pestaña; si no la ves,{" "}
            <a
              href={rebillUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2"
            >
              abrila desde acá
            </a>
            . Esta página se actualiza sola cuando termines.
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-destructive">
            {(failure as Error).message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
