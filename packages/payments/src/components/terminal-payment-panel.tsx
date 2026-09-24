import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { formatCents, formatTimestamp } from "@arca-sdk/core/format";
import {
  describePaymentMethod,
  isSettled,
  needsInvoice,
  terminalPaymentStatusLabel,
  type TerminalPaymentSnapshot,
  type TerminalPaymentStatus,
} from "../lib/terminal-payment";

export interface TerminalPaymentSyncResult<TInvoice> {
  payment: TerminalPaymentSnapshot;
  /** The factura emitted (or replayed) by this sync, when the charge is paid. */
  invoice?: TInvoice;
}

export interface TerminalPaymentPanelProps<TInvoice> {
  /** The live row (Convex subscription); undefined while loading, null if missing. */
  payment: TerminalPaymentSnapshot | null | undefined;
  /**
   * Asks the server to re-read the charge from the vendor and, once it is
   * approved, to emit the factura. Idempotent: calling it again after the
   * factura exists replays the recorded result.
   */
  sync: () => Promise<TerminalPaymentSyncResult<TInvoice>>;
  /** Cancels the charge at the vendor (only possible before it reaches the device). */
  cancel: () => Promise<unknown>;
  /** Every factura outcome the sync produced, approved or rejected. */
  onInvoice: (invoice: TInvoice) => void;
  onClose: () => void;
  /** How often to poll while the customer is still paying. */
  pollIntervalMs?: number;
}

const BADGE_CLASSES: Record<TerminalPaymentStatus, string> = {
  pending:
    "bg-sky-600/15 text-sky-700 dark:bg-sky-400/15 dark:text-sky-400",
  approved:
    "bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400",
  action_required:
    "bg-amber-600/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400",
  failed: "bg-destructive/15 text-destructive",
  canceled: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
  refunded: "bg-muted text-muted-foreground",
};

/**
 * Follows one charge sent to the terminal: polls the vendor while the
 * customer pays (webhooks can be late, and in local development they never
 * arrive), emits the factura as soon as the charge is approved, and offers
 * the cashier the actions that make sense for each state.
 */
export function TerminalPaymentPanel<TInvoice>({
  payment,
  sync,
  cancel,
  onInvoice,
  onClose,
  pollIntervalMs = 5000,
}: TerminalPaymentPanelProps<TInvoice>) {
  const [syncing, setSyncing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const inFlight = useRef(false);
  // Latest callbacks without re-arming the effects on every render.
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const onInvoiceRef = useRef(onInvoice);
  onInvoiceRef.current = onInvoice;

  /** Resolves to whether a sync ran (false when one was already in flight). */
  const runSync = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSyncing(true);
    setError(undefined);
    try {
      const result = await syncRef.current();
      if (result.invoice !== undefined) onInvoiceRef.current(result.invoice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      inFlight.current = false;
      setSyncing(false);
    }
    return true;
  }, []);

  // While the customer can still pay, poll as a fallback for the webhook.
  const status = payment?.status;
  useEffect(() => {
    if (status !== "pending") return;
    void runSync();
    const timer = setInterval(() => void runSync(), pollIntervalMs);
    return () => clearInterval(timer);
  }, [status, pollIntervalMs, runSync]);

  // The webhook flipped the charge to approved: emit the factura right away.
  // Only once per charge — after a failed or rejected emission the cashier
  // decides when to retry. While a poll is still in flight (it may have
  // read the charge as pending, and its answer may leave the row as it is)
  // the effect waits: it runs again when `syncing` drops, so the emission
  // is never skipped for good.
  const autoEmitted = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!payment || !needsInvoice(payment)) return;
    if (payment.invoiceError || payment.invoiceStatus === "rejected") return;
    if (syncing) return;
    if (autoEmitted.current === payment.reference) return;
    autoEmitted.current = payment.reference;
    void runSync().then((ran) => {
      if (!ran) autoEmitted.current = undefined;
    });
  }, [payment, runSync, syncing]);

  async function handleCancel() {
    setCancelling(true);
    setError(undefined);
    try {
      await cancel();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCancelling(false);
    }
  }

  if (payment === undefined) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Cargando el cobro…
        </CardContent>
      </Card>
    );
  }
  if (payment === null) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-3 text-sm">
          <p className="text-destructive">No se encontró el cobro.</p>
          <div>
            <Button variant="outline" size="sm" onClick={onClose}>
              Cerrar
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const approved = payment.status === "approved";
  const settled = isSettled(payment.status);
  const pendingInvoice = approved && needsInvoice(payment);
  const invoiceBlocked =
    pendingInvoice &&
    (payment.invoiceError !== undefined ||
      payment.invoiceStatus === "rejected");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Cobro con Mercado Pago Point
          <Badge className={BADGE_CLASSES[payment.status]}>
            {terminalPaymentStatusLabel(payment.status)}
          </Badge>
        </CardTitle>
        <CardDescription>
          {formatCents(payment.amountCents)}
          {payment.status === "pending" &&
            ` · vence ${formatTimestamp(payment.expiresAt)}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {payment.status === "pending" && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            El importe ya está en la terminal; el cliente elige tarjeta o QR
            ahí. Si el dispositivo no lo muestra, tocá «Actualizar» en la
            terminal.
          </p>
        )}
        {payment.status === "action_required" && (
          <p className="text-muted-foreground">
            Mercado Pago pide confirmar el resultado en la terminal antes de
            entregar la mercadería. Cuando el dispositivo lo resuelva, tocá
            «Actualizar».
          </p>
        )}
        {approved && payment.payment && (
          <p>
            {describePaymentMethod(payment.payment)}
            {payment.payment.lastFourDigits &&
              ` •••• ${payment.payment.lastFourDigits}`}
            {payment.payment.installments !== undefined &&
              payment.payment.installments > 1 &&
              ` · ${payment.payment.installments} cuotas`}
            {payment.payment.authorizationCode &&
              ` · Aut. ${payment.payment.authorizationCode}`}
          </p>
        )}
        {pendingInvoice && !invoiceBlocked && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Pago acreditado; emitiendo la factura…
          </p>
        )}
        {pendingInvoice && payment.invoiceError && (
          <p className="break-words text-destructive">
            El pago se acreditó pero la factura no se pudo emitir:{" "}
            {payment.invoiceError}
          </p>
        )}
        {pendingInvoice &&
          !payment.invoiceError &&
          payment.invoiceStatus === "rejected" && (
            <p className="text-destructive">
              El pago se acreditó pero ARCA rechazó la factura. Revisá el
              detalle del resultado y reintentá.
            </p>
          )}
        {approved && payment.invoiceStatus === "approved" && (
          <p className="text-emerald-600 dark:text-emerald-400">
            Factura emitida.
          </p>
        )}
        {(payment.status === "failed" ||
          payment.status === "canceled" ||
          payment.status === "expired") && (
          <p className="text-muted-foreground">
            El cobro no se realizó
            {payment.statusDetail ? ` (${payment.statusDetail})` : ""}. El
            ticket sigue cargado para cobrarlo de otra forma o reintentar.
          </p>
        )}
        {payment.status === "refunded" && (
          <p className="text-muted-foreground">
            Mercado Pago informó la devolución de este pago; si la factura ya
            se emitió, corresponde una nota de crédito.
          </p>
        )}
        {error && <p className="break-words text-destructive">{error}</p>}

        <div className="flex flex-wrap gap-2">
          {(payment.status === "pending" ||
            payment.status === "action_required") && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void runSync()}
              disabled={syncing}
            >
              {syncing ? "Consultando…" : "Actualizar"}
            </Button>
          )}
          {payment.status === "pending" && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCancel()}
              disabled={cancelling}
            >
              {cancelling ? "Cancelando…" : "Cancelar cobro"}
            </Button>
          )}
          {invoiceBlocked && (
            <Button size="sm" onClick={() => void runSync()} disabled={syncing}>
              {syncing ? "Emitiendo…" : "Reintentar factura"}
            </Button>
          )}
          {settled && (
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cerrar
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
