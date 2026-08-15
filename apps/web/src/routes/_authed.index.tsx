import { useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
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
import { Input } from "@arca-sdk/ui/components/input";
import { Label } from "@arca-sdk/ui/components/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";
import { settingsQueryOptions } from "#/lib/queries";
import {
  formatAmount,
  formatVoucher,
  formatYyyymmdd,
  type InvoiceRow,
} from "#/lib/types";
import { createInvoice, type CreateInvoiceResult } from "#/server/functions";

export const Route = createFileRoute("/_authed/")({ component: Home });

function parseAmount(raw: string): number | undefined {
  const normalized = raw.trim().replace(",", ".");
  if (normalized === "") return undefined;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) return undefined;
  return Math.round(value * 100) / 100;
}

function Home() {
  const { data: settings } = useQuery(settingsQueryOptions);

  if (!settings) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  if (!settings.configured) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Falta configurar ARCA</CardTitle>
          <CardDescription>
            Antes de emitir facturas hay que cargar el CUIT, el punto de venta,
            el certificado y la clave privada.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button render={<Link to="/settings" />}>Ir a Configuración</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <InvoiceForm pointOfSale={settings.pointOfSale} />
      {/* `listInvoices` requires an identity, so wait until the Convex client
          has the Clerk token rather than firing an unauthenticated query. */}
      <Authenticated>
        <InvoiceHistory />
      </Authenticated>
    </div>
  );
}

function InvoiceForm({ pointOfSale }: { pointOfSale: number }) {
  const [rawAmount, setRawAmount] = useState("");
  const [result, setResult] = useState<CreateInvoiceResult | undefined>();

  const mutation = useMutation({
    mutationFn: (amount: number) => createInvoice({ data: { amount } }),
    onSuccess: (data) => {
      setResult(data);
      if (data.status === "approved") setRawAmount("");
    },
  });

  const amount = parseAmount(rawAmount);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (amount === undefined || mutation.isPending) return;
    setResult(undefined);
    mutation.mutate(amount);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Nueva Factura C</CardTitle>
        <CardDescription>
          Consumidor final, punto de venta{" "}
          {String(pointOfSale).padStart(4, "0")}. Ingresá el importe y presioná
          Enter.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={onSubmit} className="flex items-end gap-3">
          <div className="flex flex-1 flex-col gap-2">
            <Label htmlFor="amount">Importe (ARS)</Label>
            <Input
              id="amount"
              inputMode="decimal"
              placeholder="0,00"
              autoComplete="off"
              autoFocus
              value={rawAmount}
              onChange={(event) => setRawAmount(event.target.value)}
              aria-invalid={rawAmount !== "" && amount === undefined}
              className="h-12 text-2xl font-semibold md:text-2xl"
            />
          </div>
          <Button
            type="submit"
            size="lg"
            className="h-12 px-6"
            disabled={amount === undefined || mutation.isPending}
          >
            {mutation.isPending ? "Solicitando CAE…" : "Crear factura"}
          </Button>
        </form>

        {mutation.isError ? (
          <p className="text-sm text-destructive">
            Error: {(mutation.error as Error).message}
          </p>
        ) : null}

        {result ? <InvoiceResult result={result} pointOfSale={pointOfSale} /> : null}
      </CardContent>
    </Card>
  );
}

function InvoiceResult({
  result,
  pointOfSale,
}: {
  result: CreateInvoiceResult;
  pointOfSale: number;
}) {
  if (result.status === "approved") {
    return (
      <div className="rounded-lg border border-emerald-600/30 bg-emerald-600/5 p-4">
        <p className="text-sm font-medium text-emerald-600 dark:text-emerald-400">
          Factura aprobada
        </p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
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
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
      <p className="text-sm font-medium text-destructive">
        Factura rechazada por ARCA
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
    </div>
  );
}

function InvoiceHistory() {
  const { data } = useQuery(convexQuery(api.invoices.listInvoices, {}));
  const invoices = (data ?? []) as InvoiceRow[];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Últimas facturas</CardTitle>
        <CardDescription>Las 20 más recientes.</CardDescription>
      </CardHeader>
      <CardContent>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay facturas emitidas.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Fecha</TableHead>
                <TableHead>Comprobante</TableHead>
                <TableHead className="text-right">Importe</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>CAE</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((invoice) => (
                <TableRow key={invoice._id}>
                  <TableCell className="whitespace-nowrap">
                    {new Date(invoice.createdAt).toLocaleString("es-AR", {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatVoucher(invoice.pointOfSale, invoice.voucherNumber)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatAmount(invoice.amount)}
                  </TableCell>
                  <TableCell>
                    {invoice.status === "approved" ? (
                      <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
                        Aprobada
                      </Badge>
                    ) : (
                      <Badge variant="destructive">Rechazada</Badge>
                    )}
                  </TableCell>
                  <TableCell className="font-mono">
                    {invoice.cae ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
