import { useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { Pencil, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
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
  discountLabel,
  isValidDiscountPercent,
  isValidNForM,
  IVA_RATES,
  ivaRateLabel,
  pricePerKiloCents,
  type ProductDiscount,
} from "@arca-sdk/core/invoice";
import {
  centsToPriceInput,
  formatCents,
  formatGrams,
  formatTimestamp,
  parsePriceToCents,
} from "@arca-sdk/core/format";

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

/**
 * Empty → no stock value; otherwise a whole number of units. Negative values
 * are accepted: as a receive delta they remove units (breakage, expired
 * goods), and as a correction they let an oversold count be re-entered.
 */
function parseStock(raw: string): number | undefined | "invalid" {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value)) return "invalid";
  return value;
}

function stockValueOf(stockQuantity: number | undefined): string {
  return stockQuantity === undefined ? "" : String(stockQuantity);
}

/** Empty → not sold by weight; otherwise whole grams above zero. */
function parseWeight(raw: string): number | undefined | "invalid" {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value <= 0) return "invalid";
  return value;
}

function weightValueOf(weightGrams: number | undefined): string {
  return weightGrams === undefined ? "" : String(weightGrams);
}

/** "500 g · $ 100,00/kg" for the catalog list. */
function WeightCell({ product }: { product: Doc<"products"> }) {
  if (product.weightGrams === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <>
      {formatGrams(product.weightGrams)}
      <span className="block text-xs text-muted-foreground">
        {formatCents(pricePerKiloCents(product.unitPriceCents, product.weightGrams))}
        /kg
      </span>
    </>
  );
}

const MOVEMENT_LABELS: Record<Doc<"stockMovements">["reason"], string> = {
  initial: "Stock inicial",
  received: "Recepción",
  sale: "Venta",
  correction: "Corrección",
};

/** The product's recent stock history, shown while it is loaded in the form. */
function StockMovements({ productId }: { productId: Id<"products"> }) {
  const { data: movements } = useQuery(
    convexQuery(api.stock.listStockMovements, { productId }),
  );
  if (!movements || movements.length === 0) return null;
  return (
    <div className="text-sm text-muted-foreground">
      <p className="font-medium">Últimos movimientos de stock</p>
      <ul>
        {movements.map((movement) => (
          <li key={movement._id} className="tabular-nums">
            {formatTimestamp(movement._creationTime)} ·{" "}
            {MOVEMENT_LABELS[movement.reason]} ·{" "}
            {movement.delta > 0 ? `+${movement.delta}` : movement.delta}
          </li>
        ))}
      </ul>
    </div>
  );
}

type DiscountKind = "none" | ProductDiscount["kind"];

const discountKindItems: { value: DiscountKind; label: string }[] = [
  { value: "none", label: "Sin descuento" },
  { value: "percent", label: "Porcentaje" },
  { value: "price", label: "Precio oferta" },
  { value: "nForM", label: "Promo NxM (2x1, 3x2…)" },
];

function DiscountKindSelect({
  value,
  onChange,
  ariaLabel,
}: {
  value: DiscountKind;
  onChange: (value: DiscountKind) => void;
  ariaLabel?: string;
}) {
  return (
    <Select
      items={discountKindItems}
      value={value}
      onValueChange={(next) => onChange(next as DiscountKind)}
    >
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {discountKindItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const yesNoItems = [
  { value: "yes", label: "Sí" },
  { value: "no", label: "No" },
];

function GlobalDiscountSelect({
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
      items={yesNoItems}
      value={value}
      onValueChange={(next) => onChange(next as string)}
    >
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {yesNoItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The discount editor's state → the mutation payload. "invalid" keeps the
 * save button disabled (bad percent, bad price, oferta ≥ precio de lista, or
 * a malformed NxM promo).
 */
function parseDiscount(
  kind: DiscountKind,
  value: string,
  unitPriceCents: number | undefined,
): ProductDiscount | undefined | "invalid" {
  switch (kind) {
    case "none":
      return undefined;
    case "nForM": {
      const match = /^(\d+)\s*[xX]\s*(\d+)$/.exec(value.trim());
      if (!match) return "invalid";
      const buy = Number(match[1]);
      const pay = Number(match[2]);
      return isValidNForM(buy, pay) ? { kind: "nForM", buy, pay } : "invalid";
    }
    case "percent": {
      const percent = Number(value.trim());
      return isValidDiscountPercent(percent) ? { kind: "percent", percent } : "invalid";
    }
    case "price": {
      const cents = parsePriceToCents(value);
      if (cents === undefined) return "invalid";
      if (unitPriceCents !== undefined && cents >= unitPriceCents) {
        return "invalid";
      }
      return { kind: "price", salePriceCents: cents };
    }
  }
}

function discountKindOf(discount: ProductDiscount | undefined): DiscountKind {
  return discount?.kind ?? "none";
}

/** Label and example for the value each discount kind expects. */
const discountValueMeta: Record<
  ProductDiscount["kind"],
  { label: string; placeholder: string }
> = {
  percent: { label: "Porcentaje (1–99)", placeholder: "20" },
  price: { label: "Precio oferta (ARS)", placeholder: "990,00" },
  nForM: { label: "Promo (lleva x paga)", placeholder: "3x2" },
};

function discountValueOf(discount: ProductDiscount | undefined): string {
  if (discount?.kind === "percent") return String(discount.percent);
  if (discount?.kind === "price") {
    return centsToPriceInput(discount.salePriceCents);
  }
  if (discount?.kind === "nForM") return `${discount.buy}x${discount.pay}`;
  return "";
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
      <ProductForm products={products} />
      <ProductList products={products} />
    </div>
  );
}

function ProductForm({
  products,
}: {
  products: Doc<"products">[] | undefined;
}) {
  const [barcode, setBarcode] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [weight, setWeight] = useState("");
  const [stock, setStock] = useState("");
  const [ivaRateId, setIvaRateId] = useState(String(DEFAULT_IVA_RATE_ID));
  const [discountKind, setDiscountKind] = useState<DiscountKind>("none");
  const [discountValue, setDiscountValue] = useState("");
  const [globalApplies, setGlobalApplies] = useState("yes");
  /** Barcode whose stored values were loaded into the form by a scan. */
  const [loadedBarcode, setLoadedBarcode] = useState<string | undefined>();
  const barcodeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);

  function clearFields() {
    setName("");
    setPrice("");
    setWeight("");
    setStock("");
    setIvaRateId(String(DEFAULT_IVA_RATE_ID));
    setDiscountKind("none");
    setDiscountValue("");
    setGlobalApplies("yes");
    setLoadedBarcode(undefined);
  }

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.products.upsertProduct),
    onSuccess: () => {
      setBarcode("");
      clearFields();
      // Back to the scanner: the next scan starts the next edit.
      barcodeRef.current?.focus();
    },
  });
  const receive = useMutation({
    mutationFn: useConvexMutation(api.stock.receiveStock),
  });

  /** The product this barcode would update, if it already exists. */
  const existing = products?.find((p) => p.barcode === barcode.trim());

  /**
   * A scanner types the code and sends Enter. Instead of submitting a
   * half-empty form, Enter loads the scanned product into the form (price,
   * IVA, discount) and jumps to the price field ready to overwrite — or, for
   * an unknown code, jumps to the name field to create it.
   */
  function handleBarcodeEnter(event: React.KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (barcode.trim() === "") return;
    if (existing) {
      setName(existing.name);
      setPrice(centsToPriceInput(existing.unitPriceCents));
      setWeight(weightValueOf(existing.weightGrams));
      // For an existing product the stock field is a receive delta, not the
      // total, so it starts empty; the current count shows below the form.
      setStock("");
      setIvaRateId(String(existing.ivaRateId ?? DEFAULT_IVA_RATE_ID));
      setDiscountKind(discountKindOf(existing.discount));
      setDiscountValue(discountValueOf(existing.discount));
      setGlobalApplies(existing.globalDiscountApplies === false ? "no" : "yes");
      setLoadedBarcode(existing.barcode);
      // After the state lands in the DOM, put the cursor on the price with
      // the current value selected, so typing replaces it directly.
      requestAnimationFrame(() => {
        priceRef.current?.focus();
        priceRef.current?.select();
      });
    } else {
      nameRef.current?.focus();
    }
  }

  const priceCents = parsePriceToCents(price);
  const weightGrams = parseWeight(weight);
  const stockInput = parseStock(stock);
  /** For an existing product the field is a receive delta, so 0 says nothing. */
  const stockInvalid =
    stockInput === "invalid" || (existing !== undefined && stockInput === 0);
  const discount = parseDiscount(discountKind, discountValue, priceCents);
  const canSave =
    barcode.trim() !== "" &&
    name.trim() !== "" &&
    priceCents !== undefined &&
    weightGrams !== "invalid" &&
    !stockInvalid &&
    discount !== "invalid";

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    // canSave already rules out an invalid weight (TS narrows through it).
    if (!canSave || upsert.isPending) return;
    upsert.mutate({
      barcode: barcode.trim(),
      name: name.trim(),
      unitPriceCents: priceCents!,
      ivaRateId: Number(ivaRateId),
      weightGrams,
      discount,
      globalDiscountApplies: globalApplies === "no" ? false : undefined,
      // Only a new product takes its opening count from this form; edits
      // never set totals here (corrections live in the row editor).
      stockQuantity:
        existing || typeof stockInput !== "number" ? undefined : stockInput,
    });
    if (existing && typeof stockInput === "number" && stockInput !== 0) {
      receive.mutate({ productId: existing._id, delta: stockInput });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Producto</CardTitle>
        <CardDescription>
          Escaneá un código de barras en el primer campo: si el producto ya
          existe, el formulario se carga con sus datos y el cursor salta al
          precio, listo para cambiarlo; si no existe, pasa al nombre para
          crearlo. Guardar un código existente lo actualiza en lugar de
          duplicarlo. El precio es final
          (IVA incluido); la alícuota solo se usa para discriminar el IVA en
          Facturas A y B. El peso es opcional: si lo cargás, las etiquetas
          de góndola muestran el peso y el precio por kilo. El descuento
          puede ser un porcentaje, un precio de
          oferta o una promo NxM (2x1, 3x2, 3x1…); &ldquo;Aplica desc.
          global&rdquo; decide si el
          descuento de todo el ticket (por ejemplo, por pago en efectivo) se
          suma al descuento propio del producto. El stock es opcional: dejá el
          campo vacío para no controlarlo. En un producto nuevo el campo es el
          stock inicial; en uno existente es &ldquo;recibir stock&rdquo; y suma
          unidades al total (negativo para restar por rotura o vencimiento).
          Cada factura aprobada descuenta lo vendido; para corregir el total
          tras un recuento usá el lápiz de la fila.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_2fr_1fr_5rem_5rem_auto_auto] sm:items-end">
              <Field>
                <FieldLabel htmlFor="barcode">Código de barras</FieldLabel>
                <Input
                  id="barcode"
                  ref={barcodeRef}
                  autoFocus
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Escaneá o tipeá el código"
                  value={barcode}
                  onChange={(event) => {
                    const next = event.target.value;
                    setBarcode(next);
                    // The loaded values belong to the scanned product; once
                    // the barcode diverges from it, they must not leak into
                    // another product, so the form starts over.
                    if (
                      loadedBarcode !== undefined &&
                      next.trim() !== loadedBarcode
                    ) {
                      clearFields();
                    }
                  }}
                  onKeyDown={handleBarcodeEnter}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="name">Nombre</FieldLabel>
                <Input
                  id="name"
                  ref={nameRef}
                  placeholder="Yerba mate 1kg"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="price">Precio (ARS)</FieldLabel>
                <Input
                  id="price"
                  ref={priceRef}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="8450,00"
                  value={price}
                  onChange={(event) => setPrice(event.target.value)}
                  aria-invalid={price !== "" && priceCents === undefined}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="weight">Peso (g)</FieldLabel>
                <Input
                  id="weight"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="—"
                  value={weight}
                  onChange={(event) => setWeight(event.target.value)}
                  aria-invalid={weightGrams === "invalid"}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="stock">
                  {existing ? "Recibir stock" : "Stock inicial"}
                </FieldLabel>
                <Input
                  id="stock"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={existing ? "+12" : "—"}
                  value={stock}
                  onChange={(event) => setStock(event.target.value)}
                  aria-invalid={stockInvalid}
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
                {upsert.isPending
                  ? "Guardando…"
                  : existing
                    ? "Actualizar"
                    : "Guardar"}
              </Button>
            </div>
            {existing && (
              <>
                <p className="text-sm text-muted-foreground">
                  Editando <span className="font-medium">{existing.name}</span>{" "}
                  — guardar actualiza el producto existente. Stock actual:{" "}
                  <span className="font-medium tabular-nums">
                    {existing.stockQuantity ?? "no controlado"}
                  </span>
                  .
                </p>
                <StockMovements productId={existing._id} />
              </>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:items-end">
              <Field>
                <FieldLabel>Descuento</FieldLabel>
                <DiscountKindSelect
                  value={discountKind}
                  onChange={(kind) => {
                    setDiscountKind(kind);
                    setDiscountValue("");
                  }}
                  ariaLabel="Tipo de descuento"
                />
              </Field>
              {discountKind !== "none" && (
                <Field>
                  <FieldLabel htmlFor="discount-value">
                    {discountValueMeta[discountKind].label}
                  </FieldLabel>
                  <Input
                    id="discount-value"
                    inputMode={discountKind === "price" ? "decimal" : "text"}
                    autoComplete="off"
                    placeholder={discountValueMeta[discountKind].placeholder}
                    value={discountValue}
                    onChange={(event) => setDiscountValue(event.target.value)}
                    aria-invalid={discountValue !== "" && discount === "invalid"}
                  />
                </Field>
              )}
              <Field>
                <FieldLabel>Aplica desc. global</FieldLabel>
                <GlobalDiscountSelect
                  value={globalApplies}
                  onChange={setGlobalApplies}
                  ariaLabel="Aplica el descuento global del ticket"
                />
              </Field>
            </div>
            {upsert.isError && (
              <p className="text-sm text-destructive">
                {(upsert.error as Error).message}
              </p>
            )}
            {receive.isError && (
              <p className="text-sm text-destructive">
                {(receive.error as Error).message}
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
  const [filter, setFilter] = useState("");
  const remove = useMutation({
    mutationFn: useConvexMutation(api.products.removeProduct),
  });
  const seed = useMutation({
    mutationFn: useConvexMutation(api.products.seedDemoProducts),
  });

  if (!products) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  const query = filter.trim().toLowerCase();
  const visible =
    query === ""
      ? products
      : products.filter(
          (p) =>
            p.name.toLowerCase().includes(query) ||
            p.barcode.toLowerCase().includes(query),
        );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Catálogo ({products.length})</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {products.length > 0 && (
          <Input
            placeholder="Filtrar por nombre o código…"
            aria-label="Filtrar catálogo"
            className="sm:max-w-xs"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        {products.length > 0 && visible.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Ningún producto coincide con «{filter.trim()}».
          </p>
        )}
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
                <TableHead className="text-right">Peso</TableHead>
                <TableHead className="text-right">Stock</TableHead>
                <TableHead className="text-right">Descuento</TableHead>
                <TableHead className="text-right">IVA</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((product) => (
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
    centsToPriceInput(product.unitPriceCents),
  );
  const [ivaRateId, setIvaRateId] = useState(
    String(product.ivaRateId ?? DEFAULT_IVA_RATE_ID),
  );
  const [discountKind, setDiscountKind] = useState<DiscountKind>(
    discountKindOf(product.discount),
  );
  const [discountValue, setDiscountValue] = useState(
    discountValueOf(product.discount),
  );
  const [globalApplies, setGlobalApplies] = useState(
    product.globalDiscountApplies === false ? "no" : "yes",
  );
  const [stock, setStock] = useState(stockValueOf(product.stockQuantity));
  const [weight, setWeight] = useState(weightValueOf(product.weightGrams));

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.products.upsertProduct),
    onSuccess: () => setEditing(false),
  });

  const priceCents = parsePriceToCents(price);
  const weightGrams = parseWeight(weight);
  const stockInput = parseStock(stock);
  /** An untouched field must not correct stock a concurrent sale moved. */
  const stockDirty = stock !== stockValueOf(product.stockQuantity);
  const discount = parseDiscount(discountKind, discountValue, priceCents);
  const canSave =
    name.trim() !== "" &&
    priceCents !== undefined &&
    weightGrams !== "invalid" &&
    stockInput !== "invalid" &&
    discount !== "invalid";

  if (!editing) {
    return (
      <TableRow>
        <TableCell className="font-mono">{product.barcode}</TableCell>
        <TableCell className="font-medium">{product.name}</TableCell>
        <TableCell className="text-right tabular-nums">
          {formatCents(product.unitPriceCents)}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          <WeightCell product={product} />
        </TableCell>
        <TableCell className="text-right tabular-nums">
          {product.stockQuantity === undefined ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span
              className={
                product.stockQuantity <= 0 ? "text-destructive" : undefined
              }
            >
              {product.stockQuantity}
            </span>
          )}
        </TableCell>
        <TableCell className="text-right">
          {product.discount ? (
            <>
              <Badge variant="secondary">
                {discountLabel(product.discount)}
              </Badge>
              {product.globalDiscountApplies === false && (
                <span className="block text-xs text-muted-foreground">
                  sin desc. global
                </span>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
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
                setPrice(centsToPriceInput(product.unitPriceCents));
                setWeight(weightValueOf(product.weightGrams));
                setStock(stockValueOf(product.stockQuantity));
                setIvaRateId(String(product.ivaRateId ?? DEFAULT_IVA_RATE_ID));
                setDiscountKind(discountKindOf(product.discount));
                setDiscountValue(discountValueOf(product.discount));
                setGlobalApplies(
                  product.globalDiscountApplies === false ? "no" : "yes",
                );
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
        <Input
          className="text-right"
          inputMode="numeric"
          placeholder="—"
          value={weight}
          aria-label={`Peso en gramos de ${product.barcode}`}
          onChange={(event) => setWeight(event.target.value)}
          aria-invalid={weightGrams === "invalid"}
        />
      </TableCell>
      <TableCell>
        <Input
          className="text-right"
          inputMode="numeric"
          placeholder="—"
          value={stock}
          aria-label={`Corregir stock de ${product.barcode}`}
          onChange={(event) => setStock(event.target.value)}
          aria-invalid={stockInput === "invalid"}
        />
      </TableCell>
      <TableCell>
        <div className="flex flex-col gap-1">
          <DiscountKindSelect
            value={discountKind}
            onChange={(kind) => {
              setDiscountKind(kind);
              setDiscountValue("");
            }}
            ariaLabel={`Descuento de ${product.barcode}`}
          />
          {discountKind !== "none" && (
            <Input
              className="text-right"
              inputMode={discountKind === "price" ? "decimal" : "text"}
              placeholder={discountValueMeta[discountKind].placeholder}
              value={discountValue}
              aria-label={`Valor del descuento de ${product.barcode}`}
              onChange={(event) => setDiscountValue(event.target.value)}
              aria-invalid={discount === "invalid"}
            />
          )}
          <span className="text-xs text-muted-foreground">Desc. global:</span>
          <GlobalDiscountSelect
            value={globalApplies}
            onChange={setGlobalApplies}
            ariaLabel={`Descuento global de ${product.barcode}`}
          />
        </div>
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
            onClick={() => {
              if (
                discount === "invalid" ||
                stockInput === "invalid" ||
                weightGrams === "invalid"
              ) {
                return;
              }
              upsert.mutate({
                barcode: product.barcode,
                name: name.trim(),
                unitPriceCents: priceCents!,
                ivaRateId: Number(ivaRateId),
                weightGrams,
                discount,
                globalDiscountApplies:
                  globalApplies === "no" ? false : undefined,
                // Edited → correct to the counted total (empty stops
                // tracking); untouched → leave the stock alone.
                stockQuantity: !stockDirty
                  ? undefined
                  : typeof stockInput === "number"
                    ? stockInput
                    : null,
              });
            }}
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
