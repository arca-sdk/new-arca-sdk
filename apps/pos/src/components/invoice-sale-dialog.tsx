import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { Badge } from "@arca-sdk/ui/components/badge";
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
import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildFacturaTicket,
  type BusinessInfo,
  type PrintableInvoice,
} from "@arca-sdk/print/lib/receipt";
import {
  classAAuthorizationHint,
  invoiceClassLabel,
  isFacturaAFamily,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatTimestamp,
  formatVoucher,
  formatYyyymmdd,
  localUtcOffsetMinutes,
} from "@arca-sdk/core/format";
import {
  FISCAL_DEADLINE_MS,
  requestErrorMessage,
  useServerRequest,
} from "#/lib/connection.ts";
import { printableLines, type Receipt } from "#/lib/receipts.ts";
import { ticketLookupCode } from "#/lib/ticket-code.ts";
import type { Issuer } from "#/components/return-dialog.tsx";
import { invoiceSale, type CreateInvoiceResult } from "#/server/functions";

/**
 * The factura of a ticket recorded without one, opened from a row of the
 * latest tickets (F4) or of the history page: the cashier pressed the
 * ticket shortcut by mistake, the customer asked for the factura after
 * paying, or ARCA was down. The ticket is what it was — its lines and
 * total cannot change — so only the class and the receiver are asked.
 *
 * It is also the retry of a factura whose emission ended without ARCA's
 * answer ("Factura pendiente"): then nothing is asked, because the retry
 * must repeat that request to be matched against the voucher ARCA may
 * already hold. Pending tickets are independent: any of them may be
 * retried, in any order, while the register keeps selling.
 */
export function InvoiceSaleDialog({
  receipt,
  business,
  issuer,
  onOpenChange,
}: {
  /** The ticket to invoice; undefined keeps the dialog closed. */
  receipt: Receipt | undefined;
  business: BusinessInfo;
  /** Undefined while ARCA is not configured: no factura can be emitted. */
  issuer: Issuer | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={receipt !== undefined} onOpenChange={onOpenChange}>
      <DialogContent className="top-[10%] max-h-[80dvh] -translate-y-0 gap-3 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="size-4" />
            Facturar ticket
          </DialogTitle>
          <DialogDescription>
            {receipt && (
              <>
                Ticket del {formatTimestamp(receipt.createdAt)} ·{" "}
                {formatCents(receipt.totalCents)}.{" "}
              </>
            )}
            La factura se emite por el ticket tal como se cobró y lo
            reemplaza en los listados; el stock no se vuelve a descontar.
          </DialogDescription>
        </DialogHeader>
        {receipt &&
          (issuer ? (
            // Keyed by ticket so the next one starts from a clean form.
            <InvoiceSaleForm
              key={receipt.key}
              receipt={receipt}
              business={business}
              issuer={issuer}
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

/** The dialog's body for one ticket: the class and receiver, and once sent, the result. */
function InvoiceSaleForm({
  receipt,
  business,
  issuer,
  onClose,
}: {
  receipt: Receipt;
  business: BusinessInfo;
  issuer: Issuer;
  onClose: () => void;
}) {
  // Any answer from ARCA settles a pending factura (the server clears it),
  // so after a rejection the form asks for the class and receiver again.
  const [settled, setSettled] = useState(false);
  const pending = settled ? undefined : receipt.pendingInvoice;
  const classes = issuer.invoiceClasses;
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass>(
    receipt.pendingInvoice?.invoiceClass ?? classes[0]!,
  );
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicionIVAId, setReceptorCondicionIVAId] = useState(
    String(RECEPTOR_CONDITIONS_A[0].id),
  );
  const [receptorDoc, setReceptorDoc] = useState("");
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();
  const [printRequested, setPrintRequested] = useState(false);

  // Bounded like the register's own billing: the request fails once the
  // link is known to be down instead of leaving the dialog on "Facturando…".
  // The ticket is already recorded, so a retry only has to wait for the link.
  const { offline, send } = useServerRequest();

  const mutation = useMutation({
    mutationFn: (_: { print: boolean }) =>
      send(
        () =>
          invoiceSale({
            data: {
              saleId: receipt.key,
              invoiceClass,
              utcOffsetMinutes: localUtcOffsetMinutes(),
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
        FISCAL_DEADLINE_MS,
      ),
    onSuccess: (invoice, { print }) => {
      setResult(invoice);
      setPrintRequested(print);
      setSettled(true);
    },
  });

  /** The A family needs an identified receiver before the button enables. */
  const receptorReady =
    pending !== undefined ||
    !isFacturaAFamily(invoiceClass) ||
    receptorCuit.replaceAll(/\D/g, "").length === 11;
  // An approved factura closes the matter; a rejected one may be corrected
  // and sent again from the same form.
  const done = result?.status === "approved";
  const canSubmit = receptorReady && !mutation.isPending && !done && !offline;
  const label = invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[invoiceClass]);

  function submit(print: boolean) {
    if (!canSubmit) return;
    setResult(undefined);
    mutation.mutate({ print });
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      {pending ? (
        <p className="rounded-lg border border-orange-600/30 bg-orange-600/10 p-3">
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
        !done &&
        classes.length > 1 && (
          <div className="flex flex-col gap-3">
            <InvoiceClassSelector
              classes={classes}
              value={invoiceClass}
              onChange={setInvoiceClass}
              labels={{ ALEY: "Factura A (Operación sujeta a retención)" }}
            />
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
          {requestErrorMessage(mutation.error)}
        </p>
      )}
      {result && (
        <InvoiceSaleResult
          result={result}
          business={business}
          issuer={issuer}
          printOnMount={printRequested}
        />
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

/** The factura just emitted for the ticket (or the rejected attempt), with its print button. */
function InvoiceSaleResult({
  result,
  business,
  issuer,
  printOnMount,
}: {
  result: CreateInvoiceResult;
  business: BusinessInfo;
  issuer: Issuer;
  printOnMount: boolean;
}) {
  const approved = result.status === "approved";
  const printable: PrintableInvoice | undefined =
    approved && result.cae
      ? {
          createdAt: result.createdAt,
          environment: issuer.environment,
          cuit: issuer.cuit,
          pointOfSale: result.pointOfSale,
          voucherType: result.voucherType,
          voucherNumber: result.voucherNumber,
          amount: result.totalCents / 100,
          currency: "PES",
          cae: result.cae,
          caeExpiration: result.caeExpiration,
          docTipo: result.receptorDocTipo,
          docNro: result.receptorDocNro,
          receptorCondicionIVAId: result.receptorCondicionIVAId,
          netAmount: result.netCents / 100,
          ivaAmount: result.ivaCents / 100,
          ...printableLines(result.items, result.globalDiscountPercent),
          lookupCode: ticketLookupCode("invoice", result.createdAt),
        }
      : undefined;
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
        {approved ? (
          <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
            Aprobada
          </Badge>
        ) : (
          <Badge variant="destructive">Rechazada</Badge>
        )}
      </p>
      {result.cae && (
        <p className="text-muted-foreground">
          CAE <span className="font-mono">{result.cae}</span>
          {result.caeExpiration &&
            ` · vence ${formatYyyymmdd(result.caeExpiration)}`}
        </p>
      )}
      {[...result.errors, ...result.observations].length > 0 && (
        <ul
          className={`list-inside list-disc ${approved ? "text-muted-foreground" : "text-destructive"}`}
        >
          {[...result.errors, ...result.observations].map((message) => (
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
          El ticket sigue sin factura; corregí el dato y volvé a intentar.
        </p>
      )}
      {printable && (
        <PrintTicketButton
          buildTicket={(width) => buildFacturaTicket(printable, business, width)}
          showWidthToggle
          printOnMount={printOnMount}
        />
      )}
    </div>
  );
}
