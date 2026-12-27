import { useState } from "react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { FileText } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { ReceiptStatusBadge } from "@arca-sdk/reports/components/receipt-status";
import { formatCents } from "@arca-sdk/core/format";
import {
  InvoiceOrderDialog,
  type InvoiceableOrder,
} from "#/components/invoice-order-dialog";
import { formatDateTime } from "#/lib/format";
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { useSettings } from "#/lib/queries";

export const Route = createFileRoute("/_authed/history")({
  beforeLoad: ({ context }) => {
    if (context.role !== "cashier") {
      throw redirect({ to: "/" });
    }
  },
  component: HistoryPage,
});

const PAYMENT_LABELS = {
  cash: "Efectivo",
  card: "Tarjeta",
  transfer: "Transferencia",
  other: "Otro",
} as const;

function HistoryPage() {
  return (
    <Authenticated>
      <HistoryCard />
    </Authenticated>
  );
}

/**
 * The last settled/canceled comandas, so the cashier can review the day,
 * and issue the factura of one settled without it (or retry the one ARCA
 * did not answer).
 */
function HistoryCard() {
  const orders = useQuery(convexQuery(api.orders.listRecentOrders, {}));
  const recent = orders.data;
  const { data: settings } = useSettings();
  const [invoicing, setInvoicing] = useState<InvoiceableOrder | undefined>();
  // The comanda as the history has it now: a failed attempt can leave it
  // waiting on the factura that was asked for, which the dialog must then
  // repeat.
  const current = recent?.find((order) => order._id === invoicing?._id);
  const invoicingNow =
    invoicing && current?.payment
      ? {
          ...invoicing,
          pendingInvoice: current.pendingInvoice,
        }
      : invoicing;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Historial</CardTitle>
        <CardDescription>Últimas comandas cobradas o canceladas.</CardDescription>
      </CardHeader>
      <CardContent>
        {recent === undefined ? (
          <QueryPending
            queries={[orders]}
            loading="Cargando historial…"
            message="No se pudo cargar el historial."
          />
        ) : recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay comandas cerradas.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Mesa</TableHead>
                <TableHead>Cierre</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="text-right">Ítems</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Pago</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.map((order) => (
                <TableRow key={order._id}>
                  <TableCell>
                    {order.tableNumber}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {order.sectionName}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {order.closedAt ? formatDateTime(order.closedAt) : "—"}
                  </TableCell>
                  <TableCell>
                    {order.status === "closed" ? (
                      <Badge className="bg-emerald-600/15 text-emerald-600">
                        Cobrada
                      </Badge>
                    ) : (
                      <Badge className="bg-rose-600/15 text-rose-600">
                        Cancelada
                      </Badge>
                    )}
                    {order.invoiceId ? (
                      <Badge className="ml-1 bg-sky-500/15 text-sky-600">
                        Facturada
                      </Badge>
                    ) : null}
                    {order.pendingInvoice ? (
                      <span className="ml-1">
                        <ReceiptStatusBadge status="pendingInvoice" />
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {order.itemsCount}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {order.payment
                      ? formatCents(order.payment.totalCents)
                      : "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {order.payment ? PAYMENT_LABELS[order.payment.method] : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    {settings?.configured &&
                    order.status === "closed" &&
                    order.payment &&
                    !order.invoiceId ? (
                      <Button
                        variant={order.pendingInvoice ? "default" : "outline"}
                        size="sm"
                        title="Emitir la factura de esta comanda"
                        onClick={() =>
                          setInvoicing({
                            _id: order._id,
                            tableNumber: order.tableNumber,
                            closedAt: order.closedAt,
                            totalCents: order.payment!.totalCents,
                            pendingInvoice: order.pendingInvoice,
                          })
                        }
                      >
                        <FileText />
                        {order.pendingInvoice ? "Reintentar factura" : "Facturar"}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <InvoiceOrderDialog
          order={invoicingNow}
          settings={settings}
          onOpenChange={(open) => {
            if (!open) setInvoicing(undefined);
          }}
        />
      </CardContent>
    </Card>
  );
}
