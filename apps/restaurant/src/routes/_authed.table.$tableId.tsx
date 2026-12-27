import { track } from "@arca-sdk/telemetry/posthog";
import { useEffect, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { ArrowLeft, Plus } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  MenuCategorySelect,
  useNewItemCategory,
} from "#/components/menu-category-select";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Field, FieldGroup, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { Separator } from "@arca-sdk/ui/components/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import type { Floor } from "#/lib/table-layout";
import { ReceiptStatusBadge } from "@arca-sdk/reports/components/receipt-status";
import { useOperationId } from "@arca-sdk/ui/lib/operation-id";
import { settleTable, type SettleResult } from "#/server/settle";
import { useSettings } from "#/lib/queries";
import {
  RECEPTOR_CONDITIONS_A,
  availableInvoiceClasses,
  classAAuthorizationHint,
  isFacturaAFamily,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatVoucher,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import { formatTime } from "#/lib/format";

export const Route = createFileRoute("/_authed/table/$tableId")({
  component: TablePage,
});

type OrderLine = Doc<"orders">["items"][number];

const PAYMENT_LABELS = {
  cash: "Efectivo",
  card: "Tarjeta",
  transfer: "Transferencia",
  other: "Otro",
} as const;

type PaymentMethod = keyof typeof PAYMENT_LABELS;

const paymentItems = (
  Object.entries(PAYMENT_LABELS) as [PaymentMethod, string][]
).map(([value, label]) => ({ value, label }));

const STATE_BADGES = {
  available: { label: "Libre", className: "bg-emerald-600/15 text-emerald-600" },
  occupied: { label: "Ocupada", className: "bg-rose-600/15 text-rose-600" },
  bill_requested: {
    label: "Cuenta pedida",
    className: "bg-amber-500/15 text-amber-600",
  },
} as const;

function TablePage() {
  return (
    <Authenticated>
      <TableDetail />
    </Authenticated>
  );
}

/**
 * One table's comanda: what the waiter uses to load items and ask for the
 * bill, and where the cashier voids lines, applies discounts and settles
 * (optionally emitting an ARCA invoice). Every capability the UI hides from
 * waiters is enforced again server-side in Convex — hiding is UX, not
 * security.
 */
function TableDetail() {
  const { tableId } = Route.useParams();
  const client = useQueryClient();
  const detailQuery = useQuery({
    ...convexQuery(api.orders.getTableDetail, {
      tableId: tableId as Id<"tables">,
    }),
    // The Convex watch lives as long as the cache entry for this table.
    gcTime: 1000,
  });
  const detail = detailQuery.data;
  // While the order loads, the live floor can tell us whether this visit
  // will probably need the menu. The detail still decides what to render.
  useEffect(() => {
    if (detail) return;
    const floor = client.getQueryData<Floor>(convexQuery(api.tables.listFloor, {}).queryKey);
    const occupied = floor?.sections.some((section) =>
      section.tables.some((table) => table._id === tableId && table.state !== "available"),
    );
    if (!occupied) return;
    void client.prefetchQuery(convexQuery(api.menu.listMenu, {}));
    void client.prefetchQuery(convexQuery(api.menu.listCategories, {}));
  }, [client, tableId, detail]);

  // Kept here, not in the settle card: settling frees the table, and the
  // card goes away with the comanda as soon as Convex says so — often
  // before the answer arrives.
  const [settled, setSettled] = useState<Settled | undefined>();
  // A new visit at the table ends the showing: were it canceled, the free
  // table must not bring back the previous visit's "Mesa cobrada".
  if (settled && detail?.order && detail.order._id !== settled.orderId) {
    setSettled(undefined);
  }

  if (!detail) {
    return (
      <QueryPending
        queries={[detailQuery]}
        loading="Cargando mesa…"
        message="No se pudo cargar la mesa."
      />
    );
  }

  const isCashier = detail.role === "cashier";
  const stateBadge = STATE_BADGES[detail.table.state];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            search={{ section: detail.table.sectionId }}
            className="text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-5" aria-label="Volver a mesas" />
          </Link>
          <h1 className="text-lg font-semibold">
            Mesa {detail.table.number}
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {detail.table.sectionName}
            </span>
          </h1>
          <Badge className={stateBadge.className}>{stateBadge.label}</Badge>
        </div>
        {detail.order ? (
          <p className="text-sm text-muted-foreground">
            Abierta {formatTime(detail.order.openedAt)}
          </p>
        ) : null}
      </div>

      {settled &&
      (detail.order === null || detail.order._id === settled.orderId) ? (
        <SettledCard settled={settled} sectionId={detail.table.sectionId} />
      ) : null}

      {detail.order === null ? (
        <FreeTable tableId={detail.table._id} number={detail.table.number} />
      ) : (
        <OpenOrder
          tableId={detail.table._id}
          state={detail.table.state}
          order={detail.order}
          isCashier={isCashier}
          onSettled={setSettled}
        />
      )}
    </div>
  );
}

function FreeTable({
  tableId,
  number,
}: {
  tableId: Id<"tables">;
  number: number;
}) {
  const open = useMutation({
    mutationFn: useConvexMutation(api.orders.openTable),
  });
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3 p-6">
        <p className="text-sm text-muted-foreground">
          La mesa {number} está libre. Abrila cuando se sienten los clientes
          para empezar la comanda.
        </p>
        <Button onClick={() => open.mutate({ tableId })} disabled={open.isPending}>
          Abrir mesa
        </Button>
        {open.error ? (
          <p className="text-sm text-destructive">{open.error.message}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

interface OrderView {
  _id: Id<"orders">;
  openedAt: number;
  billRequestedAt: number | null;
  globalDiscountPercent: number | null;
  items: OrderLine[];
  totals: { subtotalCents: number; discountCents: number; totalCents: number };
}

function OpenOrder({
  tableId,
  state,
  order,
  isCashier,
  onSettled,
}: {
  tableId: Id<"tables">;
  state: "available" | "occupied" | "bill_requested";
  order: OrderView;
  isCashier: boolean;
  onSettled: (settled: Settled) => void;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="flex flex-col gap-6">
        <ItemsCard tableId={tableId} order={order} isCashier={isCashier} />
        <AddItemCard tableId={tableId} />
      </div>
      <div className="flex flex-col gap-6">
        <BillCard
          tableId={tableId}
          state={state}
          order={order}
          isCashier={isCashier}
        />
        {isCashier ? (
          <SettleCard tableId={tableId} order={order} onSettled={onSettled} />
        ) : null}
        {isCashier ? <CancelCard tableId={tableId} /> : null}
      </div>
    </div>
  );
}

/** The comanda lines; voided ones stay visible (struck through) as the loss trail. */
function ItemsCard({
  tableId,
  order,
  isCashier,
}: {
  tableId: Id<"tables">;
  order: OrderView;
  isCashier: boolean;
}) {
  const [voidingLineId, setVoidingLineId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const voidItem = useMutation({
    mutationFn: useConvexMutation(api.orders.voidItem),
    onSuccess: () => {
      setVoidingLineId(null);
      setVoidReason("");
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Comanda</CardTitle>
        <CardDescription>
          {isCashier
            ? "Como cajero podés anular líneas; quedan registradas con quién y por qué."
            : "Los ítems se envían a cocina al agregarlos. Para sacar uno, pedile al cajero."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {order.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay ítems cargados.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ítem</TableHead>
                <TableHead className="text-right">Cant.</TableHead>
                <TableHead className="text-right">Precio</TableHead>
                <TableHead className="text-right">Total</TableHead>
                {isCashier ? <TableHead /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.items.map((line) => {
                const voided = line.voided !== undefined;
                return (
                  <TableRow
                    key={line.lineId}
                    className={voided ? "opacity-50" : undefined}
                  >
                    <TableCell className={voided ? "line-through" : undefined}>
                      {line.name}
                      <span className="ml-2 text-xs text-muted-foreground">
                        {line.categoryLabel}
                      </span>
                      {voided ? (
                        <Badge className="ml-2 bg-muted text-muted-foreground">
                          Anulada{line.voided?.reason ? `: ${line.voided.reason}` : ""}
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {line.quantity}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCents(line.unitPriceCents)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCents(line.unitPriceCents * line.quantity)}
                    </TableCell>
                    {isCashier ? (
                      <TableCell className="text-right">
                        {!voided && voidingLineId !== line.lineId ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setVoidingLineId(line.lineId);
                              setVoidReason("");
                            }}
                          >
                            Anular
                          </Button>
                        ) : null}
                        {voidingLineId === line.lineId ? (
                          <div className="flex items-center justify-end gap-2">
                            <Input
                              className="h-8 w-36"
                              placeholder="Motivo (opcional)"
                              value={voidReason}
                              onChange={(e) => setVoidReason(e.target.value)}
                            />
                            <Button
                              variant="destructive"
                              size="sm"
                              disabled={voidItem.isPending}
                              onClick={() =>
                                voidItem.mutate({
                                  tableId,
                                  lineId: line.lineId,
                                  reason: voidReason || undefined,
                                })
                              }
                            >
                              Confirmar
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setVoidingLineId(null)}
                            >
                              Cancelar
                            </Button>
                          </div>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {voidItem.error ? (
          <p className="mt-2 text-sm text-destructive">
            {voidItem.error.message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * Adding items: search the carta, or create one in flight (optionally saving
 * it to the carta for next time). Both roles can do this.
 */
function AddItemCard({ tableId }: { tableId: Id<"tables"> }) {
  const {
    category: newCategory,
    setCategory: setNewCategory,
    labels,
    loading: loadingCategories,
    categoriesQuery,
  } = useNewItemCategory();
  const menuQuery = useQuery(convexQuery(api.menu.listMenu, {}));
  const menu = menuQuery.data;
  const addItem = useMutation({
    mutationFn: useConvexMutation(api.orders.addItem),
  });

  const [search, setSearch] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [saveToMenu, setSaveToMenu] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const qty = Number.parseInt(quantity, 10);
  const qtyValid = Number.isInteger(qty) && qty > 0 && qty <= 999;

  const matches = (menu ?? [])
    .filter((item) => item.active && labels.has(item.category))
    .filter((item) =>
      search.trim().length === 0
        ? true
        : item.name.toLowerCase().includes(search.trim().toLowerCase()),
    )
    .sort((a, b) => a.name.localeCompare(b.name, "es"))
    .slice(0, 8);

  function submitNewItem() {
    if (!newCategory) return;
    setFormError(null);
    const priceCents = parsePriceToCents(newPrice);
    if (newName.trim().length === 0) {
      setFormError("Poné un nombre para el ítem.");
      return;
    }
    if (priceCents === undefined) {
      setFormError("Precio inválido: usá pesos, por ejemplo 1850 o 1850,50.");
      return;
    }
    if (!qtyValid) {
      setFormError("La cantidad debe ser un entero entre 1 y 999.");
      return;
    }
    addItem.mutate(
      {
        tableId,
        quantity: qty,
        newItem: {
          name: newName.trim(),
          category: newCategory,
          unitPriceCents: priceCents,
          saveToMenu,
        },
      },
      {
        onSuccess: () => {
          setNewName("");
          setNewPrice("");
          setShowNew(false);
        },
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Agregar ítems</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-end gap-3">
          <Field className="flex-1">
            <FieldLabel htmlFor="menu-search">Buscar en la carta</FieldLabel>
            <Input
              id="menu-search"
              placeholder="Milanesa, gaseosa…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Field>
          <Field className="w-24">
            <FieldLabel htmlFor="quantity">Cantidad</FieldLabel>
            <Input
              id="quantity"
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </Field>
        </div>

        {menu === undefined || loadingCategories ? (
          <QueryPending
            queries={[menuQuery, categoriesQuery]}
            loading="Cargando carta…"
            message="No se pudo cargar la carta."
          />
        ) : labels.size === 0 ? (
          <p className="text-sm text-muted-foreground">
            No hay categorías activas. El cajero puede crear o restaurar una
            en la carta.
          </p>
        ) : matches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nada en la carta con ese nombre: cargalo como ítem nuevo.
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {matches.map((item) => (
              <li
                key={item._id}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <div>
                  <p className="text-sm">{item.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {labels.get(item.category)} ·{" "}
                    {formatCents(item.unitPriceCents)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!qtyValid || addItem.isPending}
                  onClick={() =>
                    addItem.mutate({
                      tableId,
                      quantity: qty,
                      menuItemId: item._id,
                    })
                  }
                >
                  <Plus className="size-4" /> Agregar
                </Button>
              </li>
            ))}
          </ul>
        )}

        <Separator />

        {showNew ? (
          <FieldGroup className="gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="new-name">Nombre</FieldLabel>
                <Input
                  id="new-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel>Categoría</FieldLabel>
                <MenuCategorySelect
                  value={newCategory}
                  onChange={setNewCategory}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-price">Precio (ARS)</FieldLabel>
                <Input
                  id="new-price"
                  inputMode="decimal"
                  placeholder="1850,50"
                  value={newPrice}
                  onChange={(e) => setNewPrice(e.target.value)}
                />
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={saveToMenu}
                  onChange={(e) => setSaveToMenu(e.target.checked)}
                />
                Guardar en la carta
              </label>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                onClick={submitNewItem}
                disabled={!newCategory || addItem.isPending}
              >
                Agregar a la comanda
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowNew(false)}
              >
                Cancelar
              </Button>
            </div>
          </FieldGroup>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={!newCategory}
            onClick={() => {
              setSaveToMenu(false);
              setShowNew(true);
            }}
          >
            Ítem nuevo (no está en la carta)
          </Button>
        )}

        {formError ? (
          <p className="text-sm text-destructive">{formError}</p>
        ) : null}
        {addItem.error ? (
          <p className="text-sm text-destructive">{addItem.error.message}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Totals + the bill state machine (pedir cuenta / reabrir) + cashier discount. */
function BillCard({
  tableId,
  state,
  order,
  isCashier,
}: {
  tableId: Id<"tables">;
  state: "available" | "occupied" | "bill_requested";
  order: OrderView;
  isCashier: boolean;
}) {
  const requestBill = useMutation({
    mutationFn: useConvexMutation(api.orders.requestBill),
  });
  const reopenBill = useMutation({
    mutationFn: useConvexMutation(api.orders.reopenBill),
  });
  const setDiscount = useMutation({
    mutationFn: useConvexMutation(api.orders.setDiscount),
  });
  const [discountInput, setDiscountInput] = useState("");

  const actionError =
    requestBill.error ?? reopenBill.error ?? setDiscount.error;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cuenta</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Subtotal</span>
          <span className="tabular-nums">
            {formatCents(order.totals.subtotalCents)}
          </span>
        </div>
        {order.globalDiscountPercent ? (
          <div className="flex justify-between">
            <span className="text-muted-foreground">
              Descuento {order.globalDiscountPercent}%
            </span>
            <span className="tabular-nums">
              −{formatCents(order.totals.discountCents)}
            </span>
          </div>
        ) : null}
        <Separator />
        <div className="flex justify-between text-base font-semibold">
          <span>Total</span>
          <span className="tabular-nums">
            {formatCents(order.totals.totalCents)}
          </span>
        </div>

        {isCashier ? (
          <div className="flex items-end gap-2">
            <Field className="flex-1">
              <FieldLabel htmlFor="discount">Descuento (%)</FieldLabel>
              <Input
                id="discount"
                inputMode="numeric"
                placeholder="10"
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
              />
            </Field>
            <Button
              variant="outline"
              size="sm"
              disabled={setDiscount.isPending}
              onClick={() => {
                const percent = Number.parseInt(discountInput, 10);
                setDiscount.mutate({
                  tableId,
                  percent: Number.isInteger(percent) ? percent : null,
                });
                setDiscountInput("");
              }}
            >
              Aplicar
            </Button>
            {order.globalDiscountPercent ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={setDiscount.isPending}
                onClick={() => setDiscount.mutate({ tableId, percent: null })}
              >
                Quitar
              </Button>
            ) : null}
          </div>
        ) : null}

        {state === "occupied" ? (
          <Button
            onClick={() => requestBill.mutate({ tableId })}
            disabled={requestBill.isPending}
          >
            Pedir cuenta
          </Button>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              Cuenta pedida{" "}
              {order.billRequestedAt
                ? `a las ${formatTime(order.billRequestedAt)}`
                : ""}
              . Si piden algo más, la mesa vuelve a Ocupada.
            </p>
            <Button
              variant="outline"
              onClick={() => reopenBill.mutate({ tableId })}
              disabled={reopenBill.isPending}
            >
              Reabrir comanda
            </Button>
          </div>
        )}

        {actionError ? (
          <p className="text-sm text-destructive">{actionError.message}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * The settle flow surfaces WSFE rejections as an Error whose message carries
 * "[code] msg" segments (see server/settle.ts); recover them for the shared
 * hint.
 */
function wsfeErrors(message: string): { code: number; msg: string }[] {
  return [...message.matchAll(/\[(\d+)\]\s*([^[]*)/g)].map((match) => ({
    code: Number(match[1]),
    msg: (match[2] ?? "").trim(),
  }));
}

/**
 * Cashier-only: charge the table, optionally emitting an ARCA invoice. The
 * class options come from the configured issuer condition, mirroring apps/pos
 * (Monotributo → C; Responsable Inscripto → B, or A for an identified CUIT).
 */
function SettleCard({
  tableId,
  order,
  onSettled,
}: {
  tableId: Id<"tables">;
  order: OrderView;
  onSettled: (settled: Settled) => void;
}) {
  const { data: settings } = useSettings();
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [emitInvoice, setEmitInvoice] = useState(false);
  const [invoiceClass, setInvoiceClass] = useState<InvoiceClass | null>(null);
  const [receptorCuit, setReceptorCuit] = useState("");
  const [receptorCondicion, setReceptorCondicion] = useState(
    String(RECEPTOR_CONDITIONS_A[0]?.id ?? 1),
  );
  const [receptorDoc, setReceptorDoc] = useState("");

  const settle = useMutation({
    mutationFn: (data: Parameters<typeof settleTable>[0]["data"]) =>
      settleTable({ data }),
    // The comanda that was sent, not the one on screen by now: the table
    // may already show the next visit when the answer arrives.
    onSuccess: (result, { paymentMethod, orderId }) => {
      track("table_settled");
      if (result.invoicePending) track("invoice_pending");
      else if (result.invoice) track(`invoice_${result.invoice.status}`);
      invoiceOperation.clear();
      onSettled({
        orderId: (orderId ?? order._id) as Id<"orders">,
        method: paymentMethod,
        result,
      });
    },
  });

  const configured = settings?.configured === true;
  const classes = configured
    ? availableInvoiceClasses(
        settings.issuerIvaCondition,
        settings.facturaALeyenda,
      )
    : [];
  const classItems = classes.map((c) => ({
    value: c,
    label:
      c === "ALEY" ? "Factura A (Operación sujeta a retención)" : `Factura ${c}`,
  }));
  const selectedClass =
    invoiceClass && classes.includes(invoiceClass)
      ? invoiceClass
      : (classes[0] ?? null);
  // The key of the request for the factura. The server emits under a claim
  // of the comanda itself (see settleTable), so this one only tells it the
  // page knows about claims; it still names one request per set of fiscal
  // data, as the POS and the web app send it.
  const invoiceOperation = useOperationId([
    tableId,
    order._id,
    order.totals.totalCents,
    emitInvoice,
    selectedClass,
    receptorCuit,
    receptorCondicion,
    receptorDoc,
  ]);

  const hasItems = order.items.some((line) => line.voided === undefined);
  const authorizationHint = settle.error
    ? classAAuthorizationHint(
        emitInvoice ? selectedClass : null,
        wsfeErrors(settle.error.message),
      )
    : undefined;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cobrar</CardTitle>
        <CardDescription>
          Registra el pago, cierra la comanda y libera la mesa.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Field>
          <FieldLabel>Medio de pago</FieldLabel>
          <Select
            items={paymentItems}
            value={method}
            onValueChange={(next) => setMethod(next as PaymentMethod)}
          >
            <SelectTrigger className="w-full" aria-label="Medio de pago">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {paymentItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={emitInvoice}
            disabled={!configured}
            onChange={(e) => setEmitInvoice(e.target.checked)}
          />
          Emitir factura ARCA
        </label>
        {!configured ? (
          <p className="text-xs text-muted-foreground">
            Para facturar, primero cargá el CUIT y los certificados en{" "}
            <Link to="/settings" className="underline">
              Configuración
            </Link>
            .
          </p>
        ) : null}

        {emitInvoice && configured ? (
          <>
            <Field>
              <FieldLabel>Tipo de factura</FieldLabel>
              <Select
                items={classItems}
                value={selectedClass ?? undefined}
                onValueChange={(next) =>
                  setInvoiceClass(next as InvoiceClass)
                }
              >
                <SelectTrigger className="w-full" aria-label="Tipo de factura">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {classItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {selectedClass !== null && isFacturaAFamily(selectedClass) ? (
              <>
                <Field>
                  <FieldLabel htmlFor="receptor-cuit">
                    CUIT del receptor
                  </FieldLabel>
                  <Input
                    id="receptor-cuit"
                    inputMode="numeric"
                    placeholder="30-12345678-9"
                    value={receptorCuit}
                    onChange={(e) => setReceptorCuit(e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel>Condición IVA del receptor</FieldLabel>
                  <Select
                    items={RECEPTOR_CONDITIONS_A.map((c) => ({
                      value: String(c.id),
                      label: c.label,
                    }))}
                    value={receptorCondicion}
                    onValueChange={(next) =>
                      setReceptorCondicion(next as string)
                    }
                  >
                    <SelectTrigger
                      className="w-full"
                      aria-label="Condición IVA del receptor"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RECEPTOR_CONDITIONS_A.map((c) => (
                        <SelectItem key={c.id} value={String(c.id)}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </>
            ) : null}
            {selectedClass === "B" ? (
              <Field>
                <FieldLabel htmlFor="receptor-doc">
                  DNI/CUIT del receptor (opcional)
                </FieldLabel>
                <Input
                  id="receptor-doc"
                  inputMode="numeric"
                  value={receptorDoc}
                  onChange={(e) => setReceptorDoc(e.target.value)}
                />
              </Field>
            ) : null}
          </>
        ) : null}

        <Button
          disabled={!hasItems || settle.isPending}
          onClick={() =>
            settle.mutate({
              tableId,
              orderId: order._id,
              paymentMethod: method,
              expectedTotalCents: order.totals.totalCents,
              emitInvoice: emitInvoice && configured,
              invoiceClass:
                emitInvoice && selectedClass ? selectedClass : undefined,
              receptorCuit: receptorCuit || undefined,
              receptorCondicionIVAId: Number(receptorCondicion) || undefined,
              receptorDoc: receptorDoc || undefined,
              operationId:
                emitInvoice && configured
                  ? invoiceOperation.acquire()
                  : undefined,
              acceptsPending: true,
            })
          }
        >
          {settle.isPending
            ? "Cobrando…"
            : `Cobrar ${formatCents(order.totals.totalCents)}`}
        </Button>
        {settle.error ? (
          <>
            <p className="text-sm text-destructive">{settle.error.message}</p>
            {authorizationHint ? (
              <p className="text-sm text-muted-foreground">
                {authorizationHint}
              </p>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** A table just settled, as the page keeps showing it once the table is free. */
interface Settled {
  orderId: Id<"orders">;
  method: PaymentMethod;
  result: SettleResult;
}

/**
 * What the cashier just charged: the factura ARCA authorized, or that it
 * is pending because ARCA did not answer — the guests paid and the table
 * is free either way.
 */
function SettledCard({
  settled,
  sectionId,
}: {
  settled: Settled;
  sectionId: Id<"sections">;
}) {
  const { result, method } = settled;
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Mesa cobrada</CardTitle>
          {result.invoicePending ? (
            <ReceiptStatusBadge status="pendingInvoice" />
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p>
          Se cobró <strong>{formatCents(result.totalCents)}</strong> (
          {PAYMENT_LABELS[method]}).
        </p>
        {result.invoice ? (
          <p className="text-muted-foreground">
            Factura {formatVoucher(result.invoice.pointOfSale, result.invoice.voucherNumber)}
            {result.invoice.cae ? ` · CAE ${result.invoice.cae}` : ""}
          </p>
        ) : null}
        {result.invoicePending ? (
          <p>
            ARCA no respondió, así que la mesa quedó cobrada y la factura
            pendiente. Cuando ARCA vuelva, buscala en{" "}
            <Link to="/history" className="font-medium underline">
              Historial
            </Link>{" "}
            y tocá <span className="font-medium">Reintentar factura</span>: si
            ARCA llegó a autorizarla se recupera esa, no se emite otra.
          </p>
        ) : null}
        <Button
          className="mt-2 self-start"
          render={<Link to="/" search={{ section: sectionId }} />}
        >
          Volver a mesas
        </Button>
      </CardContent>
    </Card>
  );
}

/** Cashier-only: void the whole visit without charging. */
function CancelCard({ tableId }: { tableId: Id<"tables"> }) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const cancel = useMutation({
    mutationFn: useConvexMutation(api.orders.cancelOrder),
  });

  return (
    <Card>
      <CardContent className="flex flex-col gap-2 p-4">
        {confirming ? (
          <>
            <p className="text-sm text-muted-foreground">
              Se anulan todas las líneas y la mesa queda libre, sin cobrar.
            </p>
            <Input
              placeholder="Motivo (opcional)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="flex gap-2">
              <Button
                variant="destructive"
                size="sm"
                disabled={cancel.isPending}
                onClick={() =>
                  cancel.mutate({ tableId, reason: reason || undefined })
                }
              >
                Cancelar comanda
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirming(false)}
              >
                Volver
              </Button>
            </div>
          </>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="self-start text-destructive"
            onClick={() => setConfirming(true)}
          >
            Cancelar comanda sin cobrar
          </Button>
        )}
        {cancel.error ? (
          <p className="text-sm text-destructive">{cancel.error.message}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
