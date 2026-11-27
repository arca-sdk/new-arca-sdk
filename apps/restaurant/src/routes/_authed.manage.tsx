import { useState } from "react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { FileText, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { Field, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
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
import { settingsQueryOptions } from "#/lib/queries";

/**
 * Cashier-only salón admin: sections (floors/areas), the tables inside them,
 * and the history of settled/canceled comandas. Waiters are bounced to the
 * floor view; Convex enforces the same rule server-side.
 */
export const Route = createFileRoute("/_authed/manage")({
  beforeLoad: ({ context }) => {
    if (context.role !== "cashier") {
      throw redirect({ to: "/" });
    }
  },
  component: ManagePage,
});

const PAYMENT_LABELS = {
  cash: "Efectivo",
  card: "Tarjeta",
  transfer: "Transferencia",
  other: "Otro",
} as const;

function ManagePage() {
  return (
    <Authenticated>
      <div className="flex flex-col gap-6">
        <SectionsCard />
        <HistoryCard />
      </div>
    </Authenticated>
  );
}

function SectionsCard() {
  const { data: floor } = useQuery(convexQuery(api.tables.listFloor, {}));
  const createSection = useMutation({
    mutationFn: useConvexMutation(api.sections.createSection),
  });
  const [newSectionName, setNewSectionName] = useState("");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Secciones y mesas</CardTitle>
        <CardDescription>
          Agrupá las mesas por piso o zona (Planta baja, Terraza…). Las mesas
          ocupadas o por cobrar no se pueden eliminar.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (newSectionName.trim().length === 0) return;
            createSection.mutate(
              { name: newSectionName },
              { onSuccess: () => setNewSectionName("") },
            );
          }}
        >
          <Field className="w-64">
            <FieldLabel htmlFor="new-section">Nueva sección</FieldLabel>
            <Input
              id="new-section"
              placeholder="Planta baja"
              value={newSectionName}
              onChange={(e) => setNewSectionName(e.target.value)}
            />
          </Field>
          <Button type="submit" disabled={createSection.isPending}>
            Crear sección
          </Button>
        </form>
        {createSection.error ? (
          <p className="text-sm text-destructive">
            {createSection.error.message}
          </p>
        ) : null}

        {floor === undefined ? (
          <p className="text-sm text-muted-foreground">Cargando salón…</p>
        ) : floor.sections.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Sin secciones todavía: creá la primera para empezar a agregar
            mesas.
          </p>
        ) : (
          floor.sections.map((section) => (
            <SectionEditor key={section._id} section={section} />
          ))
        )}
      </CardContent>
    </Card>
  );
}

interface SectionView {
  _id: Id<"sections">;
  name: string;
  tables: {
    _id: Id<"tables">;
    number: number;
    state: "available" | "occupied" | "bill_requested";
  }[];
}

function SectionEditor({ section }: { section: SectionView }) {
  const renameSection = useMutation({
    mutationFn: useConvexMutation(api.sections.renameSection),
  });
  const deleteSection = useMutation({
    mutationFn: useConvexMutation(api.sections.deleteSection),
  });
  const createTable = useMutation({
    mutationFn: useConvexMutation(api.tables.createTable),
  });
  const deleteTable = useMutation({
    mutationFn: useConvexMutation(api.tables.deleteTable),
  });

  const [name, setName] = useState(section.name);
  const [newTableNumber, setNewTableNumber] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const error =
    renameSection.error ??
    deleteSection.error ??
    createTable.error ??
    deleteTable.error;

  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field className="w-56">
          <FieldLabel htmlFor={`section-name-${section._id}`}>
            Nombre
          </FieldLabel>
          <Input
            id={`section-name-${section._id}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {name.trim() !== section.name ? (
          <Button
            size="sm"
            variant="outline"
            disabled={renameSection.isPending}
            onClick={() =>
              renameSection.mutate({ sectionId: section._id, name })
            }
          >
            Renombrar
          </Button>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {confirmingDelete ? (
            <>
              <Button
                size="sm"
                variant="destructive"
                disabled={deleteSection.isPending}
                onClick={() =>
                  deleteSection.mutate({ sectionId: section._id })
                }
              >
                Eliminar sección y sus mesas
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfirmingDelete(false)}
              >
                Volver
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              onClick={() => setConfirmingDelete(true)}
            >
              <Trash2 className="size-4" aria-label="Eliminar sección" />
            </Button>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {section.tables.map((table) => (
          <span
            key={table._id}
            className="flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
          >
            Mesa {table.number}
            {table.state === "available" ? (
              <button
                type="button"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => deleteTable.mutate({ tableId: table._id })}
                aria-label={`Eliminar mesa ${table.number}`}
              >
                <Trash2 className="size-3.5" />
              </button>
            ) : (
              <Badge className="bg-amber-500/15 text-amber-600">en uso</Badge>
            )}
          </span>
        ))}
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const number = Number.parseInt(newTableNumber, 10);
            if (!Number.isInteger(number)) return;
            createTable.mutate(
              { sectionId: section._id, number },
              { onSuccess: () => setNewTableNumber("") },
            );
          }}
        >
          <Input
            className="h-8 w-24"
            inputMode="numeric"
            placeholder="Nº mesa"
            aria-label={`Nueva mesa en ${section.name}`}
            value={newTableNumber}
            onChange={(e) => setNewTableNumber(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={createTable.isPending}
          >
            Agregar mesa
          </Button>
        </form>
      </div>

      {error ? (
        <p className="mt-2 text-sm text-destructive">{error.message}</p>
      ) : null}
    </div>
  );
}

/**
 * The last settled/canceled comandas, so the cashier can review the day,
 * and issue the factura of one settled without it (or retry the one ARCA
 * did not answer).
 */
function HistoryCard() {
  const { data: recent } = useQuery(
    convexQuery(api.orders.listRecentOrders, {}),
  );
  const { data: settings } = useQuery(settingsQueryOptions);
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
          <p className="text-sm text-muted-foreground">Cargando historial…</p>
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
