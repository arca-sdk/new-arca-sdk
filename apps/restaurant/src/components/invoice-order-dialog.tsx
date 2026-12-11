import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { InvoiceClassSelector } from "@arca-sdk/ui/components/invoice-class-selector";
import { ReceptorFields } from "@arca-sdk/ui/components/receptor-fields";
import { ReceiptStatusBadge } from "@arca-sdk/reports/components/receipt-status";
import {
  availableInvoiceClasses,
  classAAuthorizationHint,
  invoiceClassLabel,
  isFacturaAFamily,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatVoucher,
  formatYyyymmdd,
} from "@arca-sdk/core/format";
import { formatDateTime } from "#/lib/format";
import { invoiceOrder, type InvoiceOutcome } from "#/server/settle";
import type { SettingsView } from "#/server/settings";

type ConfiguredSettings = Extract<SettingsView, { configured: true }>;

/** A settled comanda as the history lists it, as far as its factura goes. */
export interface InvoiceableOrder {
  _id: string;
  tableNumber: number;
  closedAt: number | null;
  totalCents: number;
  /** The factura it is waiting on, when ARCA did not answer at settle time. */
  pendingInvoice: { invoiceClass: InvoiceClass; receptor: string | null } | null;
}

/**
 * The factura of a comanda settled without one, opened from the history:
 * the cashier settled without it and the guests asked for it afterwards, or
 * ARCA did not answer at settle time ("Factura pendiente"). For a pending
 * one nothing is asked: the retry must repeat that request to be matched
 * against the voucher ARCA may already hold. Otherwise only the class and
 * the receiver are asked — the comanda is what it was.
 */
export function InvoiceOrderDialog({
  order,
  settings,
  onOpenChange,
}: {
  /** The comanda to invoice; undefined keeps the dialog closed. */
  order: InvoiceableOrder | undefined;
  settings: SettingsView | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={order !== undefined} onOpenChange={onOpenChange}>
      <DialogContent className="top-[10%] max-h-[80dvh] -translate-y-0 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <FileText className="size-4" />
              {order?.pendingInvoice ? "Reintentar factura" : "Facturar comanda"}
            </span>
          </DialogTitle>
          <DialogDescription>
            {order && (
              <>
                Mesa {order.tableNumber}
                {order.closedAt !== null
                  ? `, cobrada el ${formatDateTime(order.closedAt)}`
                  : ""}{" "}
                · {formatCents(order.totalCents)}.{" "}
              </>
            )}
            La factura se emite por lo que pagó la mesa.
          </DialogDescription>
        </DialogHeader>
        {order &&
          (settings?.configured ? (
            // Keyed by comanda so the next one starts from a clean form.
            <InvoiceOrderForm
              key={order._id}
              order={order}
              settings={settings}
              onClose={() => onOpenChange(false)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Configurá ARCA antes de emitir una factura.
            </p>
          ))}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's body for one comanda: the class and receiver, and once sent, ARCA's answer. */
function InvoiceOrderForm({
  order,
  settings,
  onClose,
}: {
  order: InvoiceableOrder;
  settings: ConfiguredSettings;
  onClose: () => void;
}) {
  const classes = availableInvoiceClasses(
    settings.issuerIvaCondition,
    settings.facturaALeyenda,
  );
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass>(
    order.pendingInvoice?.invoiceClass ?? classes[0]!,
  );
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  const [result, setResult] = useState<InvoiceOutcome | undefined>();

  const mutation = useMutation({
    mutationFn: () =>
      invoiceOrder({
        data: {
          orderId: order._id,
          // A pending comanda repeats its own factura whatever is sent here.
          invoiceClass,
          receptorCuit: isFacturaAFamily(invoiceClass)
            ? receptorCuit.trim()
            : undefined,
          receptorCondicionIVAId: isFacturaAFamily(invoiceClass)
            ? Number(receptorCondicionIVAId)
            : undefined,
          receptorDoc:
            invoiceClass === "B" && receptorDoc.trim() !== ""
              ? receptorDoc.trim()
              : undefined,
        },
      }),
    onSuccess: setResult,
  });

  // An approved factura closes the matter; a rejected one may be corrected
  // and sent again from the same form.
  const done = result?.status === "approved";
  // The comanda as the history has it now: any answer from ARCA takes a
  // pending factura off (so after a rejection the form asks for the class
  // and receiver again), and an attempt ARCA did not answer leaves the
  // comanda waiting on that one.
  const pending = done ? null : order.pendingInvoice;
  /** The A family needs an identified receiver before the button enables. */
  const receptorReady =
    pending !== null ||
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;
  const canSubmit = receptorReady && !mutation.isPending && !done;
  const label = invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[invoiceClass]);

  function submit() {
    if (!canSubmit) return;
    setResult(undefined);
    mutation.mutate();
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      {pending ? (
        <p className="rounded-lg border p-3">
          Esta comanda quedó esperando una{" "}
          <span className="font-medium">
            {invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[pending.invoiceClass])}
          </span>
          {pending.receptor && <> para {pending.receptor}</>}: ARCA no
          respondió cuando se cobró la mesa. Al reintentar, si ARCA llegó a
          autorizarla se recupera ese comprobante; solo si no existe se emite
          uno nuevo.
        </p>
      ) : (
        !done && (
          <div className="flex flex-col gap-3">
            {classes.length > 1 && (
              <InvoiceClassSelector
                classes={classes}
                value={invoiceClass}
                onChange={setInvoiceClass}
                labels={{ ALEY: "Factura A (Operación sujeta a retención)" }}
              />
            )}
            <ReceptorFields
              invoiceClass={invoiceClass}
              receptorCuit={receptorCuit}
              onReceptorCuitChange={setReceptorCuit}
              receptorCuitInvalid={receptorCuit !== "" && !receptorReady}
              receptorConditions={RECEPTOR_CONDITIONS_A}
              receptorCondicionIVAId={receptorCondicionIVAId}
              onReceptorCondicionIVAIdChange={setReceptorCondicionIVAId}
              receptorDoc={receptorDoc}
              onReceptorDocChange={setReceptorDoc}
            />
          </div>
        )
      )}

      {mutation.isError && (
        <p className="break-words text-destructive">
          {(mutation.error as Error).message}
        </p>
      )}
      {result && <InvoiceOutcomeView result={result} />}

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {done ? "Cerrar" : "Cancelar"}
        </Button>
        {!done && (
          <Button disabled={!canSubmit} onClick={submit}>
            {mutation.isPending
              ? "Facturando…"
              : pending
                ? "Reintentar factura"
                : `Facturar (${label})`}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The factura just emitted for the comanda, or the rejected attempt. */
function InvoiceOutcomeView({ result }: { result: InvoiceOutcome }) {
  const approved = result.status === "approved";
  const messages = [...result.errors, ...result.observations];
  const authorizationHint = classAAuthorizationHint(
    result.invoiceClass,
    result.errors,
  );
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        {invoiceClassLabel(result.voucherType)}{" "}
        <span className="font-mono">
          {formatVoucher(result.pointOfSale, result.voucherNumber)}
        </span>
        <ReceiptStatusBadge status={result.status} />
      </p>
      {result.cae && (
        <p className="text-muted-foreground">
          CAE <span className="font-mono">{result.cae}</span>
          {result.caeExpiration &&
            ` · vence ${formatYyyymmdd(result.caeExpiration)}`}
        </p>
      )}
      {messages.length > 0 && (
        <ul
          className={`list-inside list-disc ${approved ? "text-muted-foreground" : "text-destructive"}`}
        >
          {messages.map((message) => (
            <li key={message.code}>
              [{message.code}] {message.msg}
            </li>
          ))}
        </ul>
      )}
      {authorizationHint && (
        <p className="text-muted-foreground">{authorizationHint}</p>
      )}
      {!approved && (
        <p className="text-muted-foreground">
          La comanda sigue sin factura; corregí el dato y volvé a intentar.
        </p>
      )}
    </div>
  );
}
