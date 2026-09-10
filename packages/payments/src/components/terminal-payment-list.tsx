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
  terminalPaymentStatusLabel,
  type TerminalPaymentSnapshot,
} from "../lib/terminal-payment";

export interface UnfinishedTerminalPayment extends TerminalPaymentSnapshot {
  createdAt: number;
}

export interface TerminalPaymentListProps {
  payments: UnfinishedTerminalPayment[];
  /** Reopens the charge in the panel (polls, emits, prints). */
  onResume: (reference: string) => void;
  /** Hides a charge the cashier resolved some other way. */
  onDismiss: (reference: string) => Promise<unknown> | void;
  disabled?: boolean;
}

/**
 * Charges that left the register without a factura: still waiting on the
 * device, waiting for the cashier to verify, or paid while the tab was closed
 * (or while ARCA was down). Renders nothing when there is none.
 */
export function TerminalPaymentList({
  payments,
  onResume,
  onDismiss,
  disabled = false,
}: TerminalPaymentListProps) {
  if (payments.length === 0) return null;

  function dismiss(payment: UnfinishedTerminalPayment) {
    if (payment.status === "approved") {
      const ok = window.confirm(
        `Este cobro de ${formatCents(payment.amountCents)} está pagado y sin factura. ¿Descartarlo igual? (Solo si ya lo facturaste de otra forma.)`,
      );
      if (!ok) return;
    }
    void onDismiss(payment.reference);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cobros con Point sin terminar</CardTitle>
        <CardDescription>
          Cobros enviados a la terminal que todavía no tienen su factura (por
          ejemplo, si se cerró la pestaña o ARCA no respondió).
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {payments.map((payment) => (
          <div
            key={payment.reference}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
          >
            <div className="min-w-0">
              <p className="font-medium tabular-nums">
                {formatCents(payment.amountCents)}
                <span className="ml-2 font-normal text-muted-foreground">
                  {terminalPaymentStatusLabel(payment.status)}
                  {payment.invoiceStatus === "rejected" &&
                    " · factura rechazada"}
                  {payment.invoiceError && " · factura pendiente"}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {formatTimestamp(payment.createdAt)}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={disabled}
                onClick={() => onResume(payment.reference)}
              >
                Continuar
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => dismiss(payment)}
              >
                Descartar
              </Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
