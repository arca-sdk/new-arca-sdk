import { Badge } from "@arca-sdk/ui/components/badge";
import { formatCents } from "@arca-sdk/core/format";
import {
  isRefund,
  type ReceiptKind,
  type ReceiptStatus,
} from "../lib/receipts.ts";

/**
 * The money a receipt moved, as every list shows it: what was charged, or
 * with a minus in front what a return gave back.
 */
export function ReceiptAmount({
  receipt,
  className,
}: {
  receipt: { kind: ReceiptKind; totalCents: number };
  className?: string;
}) {
  return (
    <span className={className}>
      {isRefund(receipt) && "−"}
      {formatCents(receipt.totalCents)}
    </span>
  );
}

/** Aprobada / Rechazada / Sin factura / Factura pendiente / Devolución, as on every list of receipts. */
export function ReceiptStatusBadge({ status }: { status: ReceiptStatus }) {
  if (status === "sale") {
    return (
      <Badge className="bg-amber-600/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400">
        Sin factura
      </Badge>
    );
  }
  if (status === "pendingInvoice") {
    return (
      <Badge className="bg-orange-600/15 text-orange-700 dark:bg-orange-400/15 dark:text-orange-400">
        Factura pendiente
      </Badge>
    );
  }
  if (status === "return") {
    return (
      <Badge className="bg-sky-600/15 text-sky-700 dark:bg-sky-400/15 dark:text-sky-400">
        Devolución
      </Badge>
    );
  }
  return status === "approved" ? (
    <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
      Aprobada
    </Badge>
  ) : (
    <Badge variant="destructive">Rechazada</Badge>
  );
}
