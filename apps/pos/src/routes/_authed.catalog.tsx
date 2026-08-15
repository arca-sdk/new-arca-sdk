import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { Pencil, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@arca-sdk/ui/components/table";

export const Route = createFileRoute("/_authed/catalog")({
  component: CatalogPage,
});

import {
  DEFAULT_IVA_RATE_ID,
  IVA_RATES,
  ivaRateLabel,
} from "#/lib/invoice.ts";

const currency = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
});

const ivaItems = IVA_RATES.map((rate) => ({
  label: rate.label,
  value: String(rate.id),
}));

function IvaSelect({
  value,
  onChange,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
}) {
  return (
    <Select
      items={ivaItems}
      value={value}
      onValueChange={(next) => onChange(next as string)}
    >
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ivaItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** "1850", "1850.50" or "1850,50" (ARS) → integer cents, or undefined. */
function parsePriceCents(raw: string): number | undefined {
  const normalized = raw.trim().replace(",", ".");
  if (normalized === "") return undefined;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) return undefined;
  return cents;
}

function CatalogPage() {
  return (
    /* The queries and mutations need the Clerk identity on the Convex socket. */
    <Authenticated>
      <Catalog />
    </Authenticated>
  );
}

function Catalog() {
  const { data: products } = useQuery(
    convexQuery(api.products.listProducts, {}),
  );

  return (
    <div className="flex flex-col gap-6">
      <ProductForm />
      <ProductList products={products} />
    </div>
  );
}

function ProductForm() {
  const [barcode, setBarcode] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [ivaRateId, setIvaRateId] = useState(String(DEFAULT_IVA_RATE_ID));

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.products.upsertProduct),
    onSuccess: () => {
      setBarcode("");
      setName("");
      setPrice("");
      setIvaRateId(String(DEFAULT_IVA_RATE_ID));
    },
  });

  const priceCents = parsePriceCents(price);
  const canSave =
    barcode.trim() !== "" && name.trim() !== "" && priceCents !== undefined;

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave || upsert.isPending) return;
    upsert.mutate({
      barcode: barcode.trim(),
      name: name.trim(),
      unitPriceCents: priceCents!,
      ivaRateId: Number(ivaRateId),
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Producto</CardTitle>
        <CardDescription>
          El código de barras identifica al producto: guardar un código
          existente lo actualiza en lugar de duplicarlo. El precio es final
          (IVA incluido); la alícuota solo se usa para discriminar el IVA en
          Facturas A y B.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_2fr_1fr_auto_auto] sm:items-end">
              <Field>
                <FieldLabel htmlFor="barcode">Código de barras</FieldLabel>
                <Input
                  id="barcode"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="7790001000101"
                  value={barcode}
                  onChange={(event) => setBarcode(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="name">Nombre</FieldLabel>
                <Input
                  id="name"
                  placeholder="Yerba mate 1kg"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="price">Precio (ARS)</FieldLabel>
                <Input
                  id="price"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="8450,00"
                  value={price}
                  onChange={(event) => setPrice(event.target.value)}
                  aria-invalid={price !== "" && priceCents === undefined}
                />
              </Field>
              <Field>
                <FieldLabel>IVA</FieldLabel>
                <IvaSelect
                  value={ivaRateId}
                  onChange={setIvaRateId}
                  ariaLabel="Alícuota de IVA"
                />
              </Field>
              <Button type="submit" disabled={!canSave || upsert.isPending}>
                {upsert.isPending ? "Guardando…" : "Guardar"}
              </Button>
            </div>
            {upsert.isError && (
              <p className="text-sm text-destructive">
                {(upsert.error as Error).message}
              </p>
            )}
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function ProductList({
  products,
}: {
  products: Doc<"products">[] | undefined;
}) {
  const remove = useMutation({
    mutationFn: useConvexMutation(api.products.removeProduct),
  });
  const seed = useMutation({
    mutationFn: useConvexMutation(api.products.seedDemoProducts),
  });

  if (!products) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Catálogo ({products.length})</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {products.length === 0 ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              Todavía no hay productos.
            </p>
            <Button
              variant="outline"
              onClick={() => seed.mutate({})}
              disabled={seed.isPending}
            >
              {seed.isPending
                ? "Cargando…"
                : "Cargar productos de ejemplo"}
            </Button>
            {seed.isError && (
              <p className="text-sm text-destructive">
                {(seed.error as Error).message}
              </p>
            )}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Código</TableHead>
                <TableHead>Nombre</TableHead>
                <TableHead className="text-right">Precio</TableHead>
                <TableHead className="text-right">IVA</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((product) => (
                <ProductRow
                  key={product._id}
                  product={product}
                  onDelete={() => remove.mutate({ id: product._id })}
                  deleting={remove.isPending}
                />
              ))}
            </TableBody>
          </Table>
        )}
        {remove.isError && (
          <p className="text-sm text-destructive">
            {(remove.error as Error).message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function ProductRow({
  product,
  onDelete,
  deleting,
}: {
  product: Doc<"products">;
  onDelete: () => void;
  deleting: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(product.name);
  const [price, setPrice] = useState(
    (product.unitPriceCents / 100).toFixed(2).replace(".", ","),
  );
  const [ivaRateId, setIvaRateId] = useState(
    String(product.ivaRateId ?? DEFAULT_IVA_RATE_ID),
  );

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.products.upsertProduct),
    onSuccess: () => setEditing(false),
  });

  const priceCents = parsePriceCents(price);
  const canSave = name.trim() !== "" && priceCents !== undefined;

  if (!editing) {
    return (
      <TableRow>
        <TableCell className="font-mono">{product.barcode}</TableCell>
        <TableCell className="font-medium">{product.name}</TableCell>
        <TableCell className="text-right tabular-nums">
          {currency.format(product.unitPriceCents / 100)}
        </TableCell>
        <TableCell className="text-right text-muted-foreground">
          {ivaRateLabel(product.ivaRateId)}
        </TableCell>
        <TableCell className="text-right">
          <div className="flex justify-end gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Editar ${product.name}`}
              onClick={() => {
                setName(product.name);
                setPrice(
                  (product.unitPriceCents / 100).toFixed(2).replace(".", ","),
                );
                setIvaRateId(String(product.ivaRateId ?? DEFAULT_IVA_RATE_ID));
                setEditing(true);
              }}
            >
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Eliminar ${product.name}`}
              onClick={onDelete}
              disabled={deleting}
            >
              <Trash2 />
            </Button>
          </div>
        </TableCell>
      </TableRow>
    );
  }

  return (
    <TableRow>
      <TableCell className="font-mono">{product.barcode}</TableCell>
      <TableCell>
        <Input
          value={name}
          aria-label={`Nombre de ${product.barcode}`}
          onChange={(event) => setName(event.target.value)}
        />
      </TableCell>
      <TableCell>
        <Input
          className="text-right"
          inputMode="decimal"
          value={price}
          aria-label={`Precio de ${product.barcode}`}
          onChange={(event) => setPrice(event.target.value)}
          aria-invalid={priceCents === undefined}
        />
      </TableCell>
      <TableCell>
        <IvaSelect
          value={ivaRateId}
          onChange={setIvaRateId}
          ariaLabel={`IVA de ${product.barcode}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            disabled={!canSave || upsert.isPending}
            onClick={() =>
              upsert.mutate({
                barcode: product.barcode,
                name: name.trim(),
                unitPriceCents: priceCents!,
                ivaRateId: Number(ivaRateId),
              })
            }
          >
            {upsert.isPending ? "…" : "Guardar"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setEditing(false)}
            disabled={upsert.isPending}
          >
            Cancelar
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}
