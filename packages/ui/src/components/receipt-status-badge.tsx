import { Badge } from "./badge.tsx";

/** How a row of the comprobantes list ended: with ARCA's verdict, or without ARCA at all. */
export type ReceiptStatus = "approved" | "rejected" | "sale";

export function ReceiptStatusBadge({ status }: { status: ReceiptStatus }) {
  if (status === "sale") {
    return (
      <Badge className="bg-amber-600/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400">
        Sin factura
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
