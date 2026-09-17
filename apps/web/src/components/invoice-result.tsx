import { PrintTicketButton } from "@arca-sdk/print/components/print-ticket-button";
import {
  buildFacturaTicket,
  type BusinessInfo,
  type PrintableInvoice,
} from "@arca-sdk/print/lib/receipt";
import {
  classAAuthorizationHint,
  invoiceClassLabel,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatVoucher,
  formatYyyymmdd,
} from "@arca-sdk/core/format";
import type { CreateInvoiceResult } from "#/server/functions";

/**
 * ARCA's verdict on a factura or nota de crédito that was just emitted: the
 * CAE block with a print button when approved, the error list otherwise.
 */
export function InvoiceResult({
  result,
  pointOfSale,
  printable,
  printOnMount = false,
  business,
}: {
  result: CreateInvoiceResult;
  pointOfSale: number;
  printable?: PrintableInvoice;
  printOnMount?: boolean;
  business: BusinessInfo;
}) {
  if (result.status === "approved") {
    return (
      <div className="rounded-lg border border-emerald-600/30 bg-emerald-600/5 p-4">
        <p className="text-sm font-medium text-emerald-600 dark:text-emerald-400">
          {invoiceClassLabel(result.voucherType)} aprobada
        </p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Importe</p>
            <p className="font-mono text-lg font-semibold">
              {formatCents(result.totalCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Comprobante</p>
            <p className="font-mono text-lg font-semibold">
              {formatVoucher(pointOfSale, result.voucherNumber)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">CAE</p>
            <p className="font-mono text-lg font-semibold">{result.cae}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Vencimiento CAE</p>
            <p className="font-mono text-lg font-semibold">
              {result.caeExpiration ? formatYyyymmdd(result.caeExpiration) : "—"}
            </p>
          </div>
        </div>
        {result.observations.length > 0 ? (
          <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
            {result.observations.map((obs) => (
              <li key={obs.code}>
                Observación {obs.code}: {obs.msg}
              </li>
            ))}
          </ul>
        ) : null}
        {printable ? (
          <div className="mt-4">
            <PrintTicketButton
              buildTicket={(width) =>
                buildFacturaTicket(printable, business, width)
              }
              showWidthToggle
              printOnMount={printOnMount}
            />
          </div>
        ) : null}
      </div>
    );
  }

  const authorizationHint = classAAuthorizationHint(
    result.invoiceClass,
    result.errors,
  );
  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
      <p className="text-sm font-medium text-destructive">
        {invoiceClassLabel(result.voucherType)} rechazada por ARCA
      </p>
      <ul className="mt-2 space-y-1 text-sm">
        {result.errors.map((err) => (
          <li key={`err-${err.code}`}>
            Error {err.code}: {err.msg}
          </li>
        ))}
        {result.observations.map((obs) => (
          <li key={`obs-${obs.code}`}>
            Observación {obs.code}: {obs.msg}
          </li>
        ))}
        {result.errors.length === 0 && result.observations.length === 0 ? (
          <li>ARCA no devolvió detalles.</li>
        ) : null}
      </ul>
      {authorizationHint ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {authorizationHint}
        </p>
      ) : null}
    </div>
  );
}
