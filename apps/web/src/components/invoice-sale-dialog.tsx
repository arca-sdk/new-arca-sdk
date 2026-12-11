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
import type { BusinessInfo, PrintableInvoice } from "@arca-sdk/print/lib/receipt";
import {
  availableInvoiceClasses,
  invoiceClassLabel,
  isFacturaAFamily,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatTimestamp,
  localUtcOffsetMinutes,
} from "@arca-sdk/core/format";
import { InvoiceResult } from "#/components/invoice-result";
import { resultPrintable, type Receipt } from "#/lib/receipts";
import {
  invoiceSale,
  type CreateInvoiceResult,
  type SettingsView,
} from "#/server/functions";

type ConfiguredSettings = Extract<SettingsView, { configured: true }>;

/**
 * The factura of a ticket recorded without one, opened from a row of
 * Últimos comprobantes or of the history page: the user pressed the ticket
 * by mistake, the customer asked for the factura after paying, or ARCA was
 * down. The ticket is what it was — its amount cannot change — so only the
 * class and the receiver are asked.
 *
 * It is also the retry of a factura whose emission ended without ARCA's
 * answer ("Factura pendiente"): then nothing is asked, because the retry
 * must repeat that request to be matched against the voucher ARCA may
 * already hold. Pending tickets are independent: any of them may be
 * retried, in any order, while new sales go on.
 */
export function InvoiceSaleDialog({
  receipt,
  settings,
  business,
  onOpenChange,
}: {
  /** The ticket to invoice; undefined keeps the dialog closed. */
  receipt: Receipt | undefined;
  settings: SettingsView;
  business: BusinessInfo;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={receipt !== undefined} onOpenChange={onOpenChange}>
      <DialogContent className="top-[10%] max-h-[80dvh] -translate-y-0 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <FileText className="size-4" />
              {receipt?.pendingInvoice ? "Reintentar factura" : "Facturar ticket"}
            </span>
          </DialogTitle>
          <DialogDescription>
            {receipt && (
              <>
                Ticket del {formatTimestamp(receipt.createdAt)} ·{" "}
                {formatCents(receipt.totalCents)}.{" "}
              </>
            )}
            La factura se emite por el importe del ticket y lo reemplaza en
            los listados.
          </DialogDescription>
        </DialogHeader>
        {receipt &&
          (settings.configured ? (
            // Keyed by ticket so the next one starts from a clean form.
            <InvoiceSaleForm
              key={receipt.key}
              receipt={receipt}
              settings={settings}
              business={business}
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

/** The dialog's body for one ticket: the class and receiver, and once sent, ARCA's answer. */
function InvoiceSaleForm({
  receipt,
  settings,
  business,
  onClose,
}: {
  receipt: Receipt;
  settings: ConfiguredSettings;
  business: BusinessInfo;
  onClose: () => void;
}) {
  const classes = availableInvoiceClasses(
    settings.issuerIvaCondition,
    settings.facturaALeyenda,
  );
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass>(
    receipt.pendingInvoice?.invoiceClass ?? classes[0]!,
  );
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  // Taken when ARCA answers, so the ticket carries the emission's time.
  const [printable, setPrintable] = useState<PrintableInvoice | undefined>();
  const [printRequested, setPrintRequested] = useState(false);

  const mutation = useMutation({
    mutationFn: () =>
      invoiceSale({
        data: {
          saleId: receipt.key,
          // A pending ticket repeats its own factura whatever is sent here.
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
          utcOffsetMinutes: localUtcOffsetMinutes(),
        },
      }),
    onSuccess: (invoice) => {
      setResult(invoice);
      setPrintable(resultPrintable(invoice, settings));
    },
  });

  // An approved factura closes the matter; a rejected one may be corrected
  // and sent again from the same form.
  const done = result?.status === "approved";
  // The ticket as the list has it now (see ReceiptList): any answer from
  // ARCA takes a pending factura off (so after a rejection the form asks
  // for the class and receiver again), and an attempt ARCA did not answer
  // leaves the ticket waiting on that one.
  const pending = done ? undefined : receipt.pendingInvoice;
  /** The A family needs an identified receiver before the button enables. */
  const receptorReady =
    pending !== undefined ||
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;
  const canSubmit = receptorReady && !mutation.isPending && !done;
  const label = invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[invoiceClass]);

  function submit(print: boolean) {
    if (!canSubmit) return;
    setResult(undefined);
    setPrintable(undefined);
    setPrintRequested(print);
    mutation.mutate();
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      {pending ? (
        <p className="rounded-lg border p-3">
          Este ticket quedó esperando una{" "}
          <span className="font-medium">
            {invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[pending.invoiceClass])}
          </span>
          {pending.receptor && <> para {pending.receptor}</>}: ARCA no
          respondió cuando se pidió. Al reintentar, si ARCA llegó a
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
      {result && (
        <>
          <InvoiceResult
            result={result}
            pointOfSale={settings.pointOfSale}
            printable={printable}
            printOnMount={printRequested}
            business={business}
          />
          {result.status !== "approved" && (
            <p className="text-muted-foreground">
              El ticket sigue sin factura; corregí el dato y volvé a intentar.
            </p>
          )}
        </>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {done ? "Cerrar" : "Cancelar"}
        </Button>
        {!done && (
          <>
            <Button
              variant="outline"
              disabled={!canSubmit}
              onClick={() => submit(true)}
            >
              {pending ? "Reintentar e imprimir" : "Facturar e imprimir"}
            </Button>
            <Button disabled={!canSubmit} onClick={() => submit(false)}>
              {mutation.isPending
                ? "Facturando…"
                : pending
                  ? "Reintentar factura"
                  : `Facturar (${label})`}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
