import { formatCents } from "@arca-sdk/core/format";
import type { ReceiptSums } from "../lib/receipts.ts";
import { StatTile } from "./stat-tile.tsx";

/**
 * The three tiles over a day's receipts: invoiced, without invoice and the
 * day's total, each net of its returns (see sumReceipts). `partial` marks
 * them when the list behind them was cut.
 */
export function DayTotals({
  sums,
  partial,
}: {
  sums: ReceiptSums;
  partial: boolean;
}) {
  const suffix = partial ? " (parcial)" : "";
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <StatTile
        label={`Facturado${suffix}`}
        value={formatCents(sums.invoicedCents)}
        detail={`${sums.invoices} factura(s)${
          sums.creditNotes > 0 ? ` · ${sums.creditNotes} nota(s) de crédito` : ""
        }${sums.rejected > 0 ? ` · ${sums.rejected} rechazada(s)` : ""}`}
      />
      <StatTile
        label={`Sin factura${suffix}`}
        value={formatCents(sums.salesCents)}
        detail={`${sums.sales} venta(s)${
          sums.returns > 0 ? ` · ${sums.returns} devolución(es)` : ""
        }`}
      />
      <StatTile
        label={`Total del día${suffix}`}
        value={formatCents(sums.invoicedCents + sums.salesCents)}
        detail={`${sums.invoices + sums.sales} ticket(s)`}
      />
    </div>
  );
}
