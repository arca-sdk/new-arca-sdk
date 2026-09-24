import { Badge } from "@arca-sdk/ui/components/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { formatCents, formatYyyymmdd } from "@arca-sdk/core/format";
import { isRefund, itemTotalCents, type Receipt } from "#/lib/receipts.ts";

/**
 * The money a receipt moved, as every list shows it: what was charged, or
 * with a minus in front what a return gave back.
 */
export function ReceiptAmount({
  receipt,
  className,
}: {
  receipt: Pick<Receipt, "kind" | "totalCents">;
  className?: string;
}) {
  return (
    <span className={className}>
      {isRefund(receipt) && "−"}
      {formatCents(receipt.totalCents)}
    </span>
  );
}

/** Aprobada / Rechazada / Sin factura / Factura pendiente / Devolución, as on every list of tickets. */
export function ReceiptStatusBadge({ status }: { status: Receipt["status"] }) {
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

/** The ticket lines and the fiscal data behind one stored ticket. */
export function ReceiptDetail({ receipt }: { receipt: Receipt }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      {receipt.items.length === 0 ? (
        <p className="text-muted-foreground">
          Este comprobante se registró sin el detalle de ítems.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Producto</TableHead>
              <TableHead>Código</TableHead>
              <TableHead className="text-right">Precio unit.</TableHead>
              <TableHead className="text-right">Cantidad</TableHead>
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {receipt.items.map((item, index) => (
              <TableRow key={index}>
                <TableCell className="font-medium">{item.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {item.custom ? (
                    <Badge variant="outline">Manual</Badge>
                  ) : (
                    item.barcode
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCents(item.unitPriceCents)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {item.quantity}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCents(itemTotalCents(item))}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <div className="flex flex-col gap-1 text-muted-foreground">
        {receipt.pendingInvoice && (
          <p className="text-orange-700 dark:text-orange-400">
            ARCA no respondió cuando se pidió la factura de este ticket.
            Reintentala: si ARCA llegó a autorizarla se recupera esa, no se
            emite otra.
          </p>
        )}
        {receipt.returnOf && <p>Devuelve: {receipt.returnOf}</p>}
        {receipt.restocked !== undefined && (
          <p>
            {receipt.restocked
              ? "Los productos volvieron al stock."
              : "Los productos no volvieron al stock."}
          </p>
        )}
        {receipt.globalDiscountPercent !== undefined && (
          <p>Descuento global {receipt.globalDiscountPercent}%</p>
        )}
        {receipt.receptor && <p>Receptor: {receipt.receptor}</p>}
        {receipt.cae && (
          <p>
            CAE <span className="font-mono">{receipt.cae}</span>
            {receipt.caeExpiration &&
              ` · vence ${formatYyyymmdd(receipt.caeExpiration)}`}
          </p>
        )}
        {receipt.errors.length > 0 && (
          <ul className="list-inside list-disc text-destructive">
            {receipt.errors.map((error) => (
              <li key={error.code}>
                [{error.code}] {error.msg}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
