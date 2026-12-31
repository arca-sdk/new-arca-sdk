import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useConvexAction, useConvexMutation } from "@convex-dev/react-query";
import { usePaginatedQuery } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { formatCents, formatTimestamp } from "@arca-sdk/core/format";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button, buttonVariants } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Input } from "@arca-sdk/ui/components/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@arca-sdk/ui/components/alert-dialog";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import { api } from "../../../convex/_generated/api";
import {
  isPartial,
  paysOrder,
  refundable,
  type StorePayment as OrderPayment,
} from "#/lib/store-payments";

function message(error: unknown) {
  return error instanceof ConvexError && typeof error.data === "string"
    ? error.data
    : "No se pudo completar la operación. Actualizá el pago y probá de nuevo.";
}

type OrderRow = FunctionReturnType<typeof api.store.listOrders>["page"][number];

/** Whether a payment is the one that paid its order. */
function isPayingPayment(order: OrderRow, payment: OrderPayment): boolean {
  return order.status === "paid" && order.payment?.id === payment.id;
}

/** What the business still holds of a payment, after any partial refund. */
function refundableCents(payment: OrderPayment): number {
  return (payment.paidCents ?? payment.amountCents) - (payment.refundedCents ?? 0);
}

/**
 * Where an order's payment stands, in the store page's words, and whether
 * the note asks the business to act (shown as a warning).
 */
function paymentNote(order: OrderRow): { text: string; warning: boolean } | undefined {
  const payment = order.payment;
  if (!payment) return undefined;
  if (order.status === "paid") {
    if (order.refundedAt !== undefined) {
      const what = payment.status === "charged_back" ? "Contracargo" : "Pago devuelto";
      if (order.saleReturn) {
        return {
          text: order.saleReturn.restocked
            ? `${what}: la venta quedó devuelta en Comprobantes y los productos volvieron al stock.`
            : `${what}: la venta quedó devuelta en Comprobantes, sin tocar el stock.`,
          warning: false,
        };
      }
      if (order.refundMissing === "credit_note") {
        return {
          text: `${what}: la venta tiene factura, así que hacé la nota de crédito desde Comprobantes.`,
          warning: true,
        };
      }
      if (order.refundMissing === "pending_invoice") {
        return {
          text: `${what}: la factura de la venta todavía espera la respuesta de ARCA. Cuando llegue, hacé la nota de crédito o la devolución desde Comprobantes.`,
          warning: true,
        };
      }
      if (order.refundMissing === "return") {
        return {
          text: `${what}: registrá la devolución de la venta desde Comprobantes.`,
          warning: true,
        };
      }
      return { text: `${what}.`, warning: false };
    }
    if (payment.status === "refunded") return { text: "Pago devuelto", warning: true };
    if (payment.status === "charged_back")
      return {
        text: "Contracargo en revisión. Verificá en Mercado Pago cuánto se debitó antes de ajustar la venta.",
        warning: true,
      };
    if (isPartial(payment) && !payment.refundedCents) {
      return {
        text: "Devolución parcial. Revisá el importe en Mercado Pago y registrá los productos devueltos en Comprobantes.",
        warning: true,
      };
    }
    if (payment.status === "in_mediation") {
      return { text: "El comprador abrió un reclamo en Mercado Pago", warning: true };
    }
    if (payment.refundedCents) {
      return order.saleGivenBack
        ? {
            text: `Mercado Pago devolvió ${formatCents(payment.refundedCents)} de este pago.`,
            warning: false,
          }
        : {
            text: `Mercado Pago devolvió ${formatCents(payment.refundedCents)} de este pago: si corresponde, registrá la devolución de esos productos desde Comprobantes.`,
            warning: true,
          };
    }
    if (order.saleGivenBack) {
      return {
        text: "Parte de la venta ya se devolvió desde Comprobantes: lo que falte se devuelve desde Mercado Pago.",
        warning: false,
      };
    }
    return undefined;
  }
  return undefined;
}

/** An amount in pesos, or with its currency when Mercado Pago charged another. */
function formatPaymentCents(cents: number, currency: string): string {
  const amount = formatCents(cents);
  return currency === "ARS" ? amount : `${amount} ${currency}`;
}

function paymentAmount(payment: OrderPayment): string {
  return formatPaymentCents(payment.paidCents ?? payment.amountCents, payment.currency);
}

/**
 * Why Mercado Pago holds money of an order that the order did not take: a
 * second payment once it was paid, or a payment for another amount than
 * its total. The operation number is how Mercado Pago's activity finds it.
 */
function unmatchedPaymentNote(order: OrderRow, payment: OrderPayment): string {
  const operation = `operación ${payment.id}`;
  if (payment.status === "refunded") {
    return `Cobro de ${paymentAmount(payment)} devuelto (${operation}).`;
  }
  if (payment.status === "charged_back") {
    return `Cobro de ${paymentAmount(payment)} con contracargo (${operation}).`;
  }
  if (isPartial(payment))
    return `Devolución parcial (${operation}). Revisá el cobro en Mercado Pago.`;
  if (payment.status !== "processed")
    return `Revisá el cobro de ${paymentAmount(payment)} en Mercado Pago (${operation}, ${payment.status}).`;
  if (order.status === "paid")
    return `Cobro adicional de ${paymentAmount(payment)} (${operation}). Revisá si corresponde devolverlo.`;
  if (order.status === "cancelled")
    return `Pago de un pedido cancelado (${operation}). Devolvé el cobro.`;
  if (paysOrder(payment, order.totalCents))
    return `Pago recibido sin stock disponible (${operation}). No se registró la venta. Devolvé el cobro.`;
  return `Cobro de ${paymentAmount(payment)} (${operation}) que no coincide con el pedido. Verificalo antes de entregar los productos.`;
}

const stateLabels = {
  unpaid: "Esperando pago",
  rejected: "Pago rechazado",
  processing: "Pago en proceso",
  review: "En revisión",
  paid: "Pagado",
  refunding: "Devolución en curso",
  refunded: "Pago devuelto",
  charged_back: "Contracargo",
  cancelled: "Cancelado",
  expired: "Reserva vencida",
} satisfies Record<OrderRow["state"], string>;

function StatusBadge({ order }: { order: OrderRow }) {
  const { state, offlinePayment, pickedUpAt } = order;
  return (
    <>
      <Badge variant={state === "paid" ? "default" : "secondary"}>
        {stateLabels[state]}
        {offlinePayment === "cash"
          ? " en efectivo"
          : offlinePayment
            ? " por transferencia"
            : ""}
      </Badge>
      {pickedUpAt !== undefined && <Badge variant="outline">Entregado</Badge>}
    </>
  );
}

const warningText = "text-sm font-medium text-destructive";

/**
 * Confirms giving a payment back to the buyer through Mercado Pago. For
 * the payment that paid the order its sale is given back too, so the
 * dialog asks whether the units go back to stock, unless the sale has a
 * factura: then only a nota de crédito gives it back, and the dialog says
 * so.
 */
function RefundDialog({
  order,
  payment,
  onClose,
}: {
  order: OrderRow;
  payment: OrderPayment;
  onClose: () => void;
}) {
  const paying = isPayingPayment(order, payment);
  const [restock, setRestock] = useState(order.pickedUpAt === undefined);
  const requestRefund = useConvexMutation(api.store.requestRefund);
  const operation = useOperationId([payment.id, restock]);
  const refund = useMutation({
    mutationFn: () =>
      requestRefund({
        orderId: order._id,
        paymentId: payment.id,
        restock: paying && !order.saleInvoiced && restock,
        operationId: operation.acquire(),
      }),
    onSuccess: onClose,
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !refund.isPending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            ¿Devolverle {formatPaymentCents(refundableCents(payment), payment.currency)} a{" "}
            {order.buyer.name}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Mercado Pago le devuelve el pago (operación {payment.id}) desde tu cuenta. No se
            puede deshacer.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {paying &&
          (order.saleInvoiced ? (
            <p className="text-sm">
              La venta del pedido tiene factura: después hacé la nota de crédito desde
              Comprobantes para darla de baja.
            </p>
          ) : (
            <div className="flex flex-col gap-3 text-sm">
              <p>La venta del pedido queda devuelta en Comprobantes y sale de los informes.</p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={restock}
                  disabled={refund.isPending}
                  onChange={(event) => setRestock(event.target.checked)}
                />
                <span>
                  Los productos vuelven al stock
                  <span className="block text-xs text-muted-foreground">
                    Desmarcalo si el comprador ya los retiró y no los devolvió.
                  </span>
                </span>
              </label>
            </div>
          ))}
        {refund.isError && <p className="text-sm text-destructive">{message(refund.error)}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={refund.isPending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={refund.isPending}
            onClick={() => refund.mutate()}
          >
            {refund.isPending ? "Devolviendo…" : "Devolver el pago"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

type CloseMethod = "cash" | "transfer" | "cancel";

const closeLabels = {
  cash: "Recibí efectivo",
  transfer: "Recibí transferencia",
  cancel: "Cancelar pedido",
} as const;

function CloseDialog({
  order,
  method,
  onClose,
}: {
  order: OrderRow;
  method: CloseMethod;
  onClose: () => void;
}) {
  const closeOrder = useConvexAction(api.storePayments.close);
  const close = useMutation({
    mutationFn: () => closeOrder({ orderId: order._id, method }),
    onSuccess: onClose,
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !close.isPending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {method === "cancel"
              ? `¿Cancelar el pedido de ${order.buyer.name}?`
              : `¿Recibiste ${formatCents(order.totalCents)} ${method === "cash" ? "en efectivo" : "por transferencia"}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Primero se cierra el link de Mercado Pago.{" "}
            {method === "cancel"
              ? "Los productos vuelven a estar disponibles en la tienda."
              : "Se registra un ticket y se descuenta el stock. Confirmá solo si ya recibiste el dinero."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {close.isError && (
          <p role="alert" className="text-sm text-destructive">
            {message(close.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={close.isPending}>Volver</AlertDialogCancel>
          <AlertDialogAction
            variant={method === "cancel" ? "destructive" : "default"}
            disabled={close.isPending}
            onClick={() => close.mutate()}
          >
            {close.isPending ? "Verificando…" : closeLabels[method]}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Share the private order page, never a cached Mercado Pago checkout. */
function PaymentLink({ link }: { link: string }) {
  const copy = useMutation({ mutationFn: async () => navigator.clipboard.writeText(link) });
  const text = encodeURIComponent(`Podés consultar y pagar tu pedido acá\n${link}`);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => copy.mutate()}>
        {copy.isSuccess ? "Link copiado" : "Copiar link de pago"}
      </Button>
      <a
        className={buttonVariants({ variant: "outline", size: "sm" })}
        href={`https://wa.me/?text=${text}`}
        target="_blank"
        rel="noreferrer"
      >
        Enviar por WhatsApp
      </a>
      {copy.isError && (
        <Input
          aria-label="Link de pago"
          value={link}
          readOnly
          onFocus={(event) => event.target.select()}
        />
      )}
    </>
  );
}

function OrderItem({ order, isAdmin }: { order: OrderRow; isAdmin: boolean }) {
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [closing, setClosing] = useState<CloseMethod | null>(null);
  const refresh = useMutation({ mutationFn: useConvexAction(api.storePayments.refresh) });
  const resume = useMutation({ mutationFn: useConvexMutation(api.store.resumeRefund) });
  const pickup = useMutation({ mutationFn: useConvexMutation(api.store.setPickedUp) });
  const { payment, refund } = order;
  const busy = !order.canRefresh || (refund !== undefined && refund.state !== "failed");
  const canRefundSale = payment && refundable(payment) && !order.saleGivenBack;
  const refunding =
    !busy &&
    [canRefundSale ? payment : undefined, ...order.unmatchedPayments].find(
      (entry) => entry && entry.id === refundingId && refundable(entry),
    );
  const note = paymentNote(order);
  return (
    <li className="flex flex-col gap-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">#{order._id.slice(-6).toUpperCase()}</span>
          <StatusBadge order={order} />
          <span className="text-sm text-muted-foreground">
            {formatTimestamp(order.createdAt)}
          </span>
        </div>
        <span className="font-semibold tabular-nums">{formatCents(order.totalCents)}</span>
      </div>
      <div className="text-sm break-words">
        {order.buyer.name} ·{" "}
        <a className="underline-offset-4 hover:underline" href={`mailto:${order.buyer.email}`}>
          {order.buyer.email}
        </a>{" "}
        ·{" "}
        <a className="underline-offset-4 hover:underline" href={`tel:${order.buyer.phone}`}>
          {order.buyer.phone}
        </a>
      </div>
      <ul className="text-sm text-muted-foreground">
        {order.items.map((item, index) => (
          <li key={index} className="flex justify-between gap-4">
            <span>
              {item.quantity} × {item.name}
            </span>
            <span className="tabular-nums">{formatCents(item.totalCents)}</span>
          </li>
        ))}
      </ul>
      {note && (
        <p className={note.warning ? warningText : "text-sm text-muted-foreground"}>
          {note.text}
        </p>
      )}
      {order.otherAccount && (
        <p className={warningText}>
          Este pedido pertenece a otra cuenta. Revisá el cobro en esa cuenta de Mercado Pago.
        </p>
      )}
      {refund && (
        <p className={warningText}>
          {refund.state === "failed"
            ? "Mercado Pago rechazó la devolución. Revisá el cobro antes de reintentar."
            : refund.state === "uncertain"
              ? "La devolución todavía no se confirmó. Verificá el estado en Mercado Pago y actualizá el cobro."
              : "Estamos esperando la confirmación de la devolución."}
        </p>
      )}
      {order.unmatchedPayments.map((entry) => (
        <div key={entry.id} className="flex flex-wrap items-center gap-2">
          <p className={warningText}>{unmatchedPaymentNote(order, entry)}</p>
          {isAdmin && !busy && refundable(entry) && (
            <Button variant="outline" size="sm" onClick={() => setRefundingId(entry.id)}>
              Devolver
            </Button>
          )}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {order.paymentLink && <PaymentLink key={order.paymentLink} link={order.paymentLink} />}
        {order.canRefresh && (
          <Button
            size="sm"
            variant="outline"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate({ orderId: order._id })}
          >
            {refresh.isPending ? "Consultando…" : "Actualizar pago"}
          </Button>
        )}
        {isAdmin && order.canRefresh && refund?.state === "uncertain" && (
          <Button
            size="sm"
            variant="outline"
            disabled={resume.isPending}
            onClick={() => resume.mutate({ orderId: order._id })}
          >
            Retomar devolución
          </Button>
        )}
        {order.canPickUp && (
          <Button
            size="sm"
            variant="outline"
            disabled={pickup.isPending}
            onClick={() => pickup.mutate({ orderId: order._id, pickedUp: !order.pickedUpAt })}
          >
            {order.pickedUpAt ? "Deshacer entrega" : "Marcar entregado"}
          </Button>
        )}
        {isAdmin &&
          order.canClose &&
          (["cash", "transfer", "cancel"] as const).map((method) => (
            <Button key={method} size="sm" variant="outline" onClick={() => setClosing(method)}>
              {closeLabels[method]}
            </Button>
          ))}
        {isAdmin && !busy && canRefundSale && payment && (
          <Button variant="outline" size="sm" onClick={() => setRefundingId(payment.id)}>
            Devolver el pago
          </Button>
        )}
      </div>
      {(refresh.isError || pickup.isError || resume.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {message(refresh.error ?? pickup.error ?? resume.error)}
        </p>
      )}
      {isAdmin && refunding && (
        <RefundDialog order={order} payment={refunding} onClose={() => setRefundingId(null)} />
      )}
      {isAdmin && closing && order.canClose && (
        <CloseDialog order={order} method={closing} onClose={() => setClosing(null)} />
      )}
    </li>
  );
}

function OrderList({ review, isAdmin }: { review: boolean; isAdmin: boolean }) {
  const { results, status, loadMore } = usePaginatedQuery(
    review ? api.store.listOrdersToReview : api.store.listOrders,
    {},
    { initialNumItems: 20 },
  );
  if (review && results.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{review ? "Cobros para revisar" : "Pedidos"}</CardTitle>
        <CardDescription>
          {review
            ? "Revisá estos cobros antes de entregar el pedido o pedir otra devolución."
            : "Los pedidos más recientes aparecen primero. Los pagos se actualizan automáticamente."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {results.map((order) => (
            <OrderItem key={order._id} order={order} isAdmin={isAdmin} />
          ))}
        </ul>
        {status === "Exhausted" && results.length === 0 && (
          <p className="text-sm text-muted-foreground">Todavía no hay pedidos.</p>
        )}
        {status === "CanLoadMore" && (
          <Button variant="outline" onClick={() => loadMore(20)}>
            Cargar más
          </Button>
        )}
        {(status === "LoadingFirstPage" || status === "LoadingMore") && (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        )}
      </CardContent>
    </Card>
  );
}

export function StoreOrders({ isAdmin }: { isAdmin: boolean }) {
  return (
    <>
      <OrderList isAdmin={isAdmin} review />
      <OrderList isAdmin={isAdmin} review={false} />
    </>
  );
}
