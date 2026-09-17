import { useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated, usePaginatedQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { Pencil, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { PromotionRow } from "../../convex/promotions";
import { parseLegacyCatalog, type LegacyCatalog } from "#/lib/legacy-catalog";
import { netContentOf } from "#/lib/net-content.ts";
import { useDebounced } from "#/lib/use-debounced.ts";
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

export const Route = createFileRoute("/_authed/_admin/catalog")({
  component: CatalogPage,
});

import {
  applyPromotions,
  DEFAULT_IVA_RATE_ID,
  discountLabel,
  isValidDiscountPercent,
  isValidNForM,
  isValidPack,
  IVA_RATES,
  ivaRateLabel,
  MAX_TAGS_PER_PRODUCT,
  normalizeTags,
  pricePerReferenceUnitCents,
  PROMOTION_NAME_MAX_LENGTH,
  TAG_MAX_LENGTH,
  type ProductDiscount,
  type PromotionTarget,
} from "@arca-sdk/core/invoice";
import {
  centsToPriceInput,
  detectNetContent,
  formatCents,
  formatNetContent,
  formatTimestamp,
  parseNetContent,
  parsePriceToCents,
  referenceUnitLabel,
  type NetContent,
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

/** Empty → pack size unknown; otherwise "500 g", "1,5 kg", "900 ml", "12 u". */
function parseContent(raw: string): NetContent | undefined | "invalid" {
  if (raw.trim() === "") return undefined;
  return parseNetContent(raw) ?? "invalid";
}

/** The content field text for a stored content: 1500 g → "1,5 kg", none → "". */
function contentValueOf(content: NetContent | undefined): string {
  return content === undefined ? "" : formatNetContent(content);
}

/** The content field text a product name implies, or "" when it says nothing. */
function contentDetectedIn(name: string): string {
  return contentValueOf(detectNetContent(name));
}

/**
 * Carries a name change into the content field while the field still says
 * what the previous name said (both empty included): typing "Yerba 1kg"
 * fills "1 kg", fixing it to "500g" follows, and a content typed by hand
 * is never overwritten.
 */
function followName(
  previousName: string,
  nextName: string,
  content: string,
  setContent: (content: string) => void,
) {
  if (content === contentDetectedIn(previousName)) {
    setContent(contentDetectedIn(nextName));
  }
}

const CONTENT_PLACEHOLDER = "500 g · 1 kg · 900 ml · 12 u";

/** "500 g · $ 100,00/kg" for the catalog list. */
function ContentCell({ product }: { product: Doc<"products"> }) {
  const content = netContentOf(product);
  if (content === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <>
      {formatNetContent(content)}
      <span className="block text-xs text-muted-foreground">
        {formatCents(pricePerReferenceUnitCents(product.unitPriceCents, content))}
        /{referenceUnitLabel(content.unit)}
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

type DiscountKind = ProductDiscount["kind"];

const discountKindItems: { value: DiscountKind; label: string }[] = [
  { value: "percent", label: "Porcentaje" },
  { value: "price", label: "Precio oferta" },
  { value: "nForM", label: "Promo NxM (2x1, 3x2…)" },
  { value: "pack", label: "Precio por cantidad (2 x $…)" },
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
 * The tags field ("Galletitas, Marca X") → the stored list, or "invalid"
 * when a tag is too long or there are too many. Order is kept: the first
 * tag with a promotion is the one that prices the product.
 */
function parseTags(value: string): string[] | "invalid" {
  const tags = normalizeTags(value.split(","));
  if (tags.length > MAX_TAGS_PER_PRODUCT) return "invalid";
  return tags.every((tag) => tag.length <= TAG_MAX_LENGTH) ? tags : "invalid";
}

function tagsValueOf(tags: readonly string[] | undefined): string {
  return (tags ?? []).join(", ");
}

/** The datalist the tag inputs suggest from: every tag with a promotion. */
const PROMOTION_TAGS_LIST_ID = "promotion-tags";

/**
 * The promotion editor's rule → the mutation payload. "invalid" keeps the
 * save button disabled (bad percent, bad price, oferta ≥ precio de lista, a
 * malformed NxM promo, or a pack that costs as much as its units at list).
 */
function parseDiscount(
  kind: DiscountKind,
  value: string,
  unitPriceCents: number | undefined,
): ProductDiscount | "invalid" {
  switch (kind) {
    case "nForM": {
      const match = /^(\d+)\s*[xX]\s*(\d+)$/.exec(value.trim());
      if (!match) return "invalid";
      const buy = Number(match[1]);
      const pay = Number(match[2]);
      return isValidNForM(buy, pay) ? { kind: "nForM", buy, pay } : "invalid";
    }
    case "pack": {
      // "2 x 16000" / "2x16.000,00": units, then the price of the whole pack.
      const match = /^(\d+)\s*[xX]\s*(.+)$/.exec(value.trim());
      if (!match) return "invalid";
      const units = Number(match[1]);
      const packPriceCents = parsePriceToCents(match[2]);
      if (packPriceCents === undefined) return "invalid";
      // A promotion for a tag applies to many prices, so only the shape is
      // checked; the server checks a product-targeted one against its price.
      if (
        !isValidPack(
          units,
          packPriceCents,
          unitPriceCents ?? Number.POSITIVE_INFINITY,
        )
      ) {
        return "invalid";
      }
      return { kind: "pack", units, packPriceCents };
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

/** Label and example for the value each discount kind expects. */
const discountValueMeta: Record<
  ProductDiscount["kind"],
  { label: string; placeholder: string }
> = {
  percent: { label: "Porcentaje (1–99)", placeholder: "20" },
  price: { label: "Precio oferta (ARS)", placeholder: "990,00" },
  nForM: { label: "Promo (lleva x paga)", placeholder: "3x2" },
  pack: { label: "Unidades x precio del pack", placeholder: "2x16000" },
};

function discountValueOf(discount: ProductDiscount | undefined): string {
  if (discount?.kind === "percent") return String(discount.percent);
  if (discount?.kind === "price") {
    return centsToPriceInput(discount.salePriceCents);
  }
  if (discount?.kind === "nForM") return `${discount.buy}x${discount.pay}`;
  if (discount?.kind === "pack") {
    return `${discount.units}x${centsToPriceInput(discount.packPriceCents)}`;
  }
  return "";
}

/** Every promotion, for the product list and the tag suggestions. */
function usePromotions(): PromotionRow[] {
  const { data } = useQuery(convexQuery(api.promotions.listPromotions, {}));
  return data ?? EMPTY_PROMOTIONS;
}

const EMPTY_PROMOTIONS: PromotionRow[] = [];

/** The `<datalist>` behind every tag input, rendered once per page. */
function PromotionTagsDatalist({ promotions }: { promotions: PromotionRow[] }) {
  return (
    <datalist id={PROMOTION_TAGS_LIST_ID}>
      {promotions.flatMap((promotion) =>
        promotion.target.kind === "tag"
          ? [<option key={promotion.id} value={promotion.target.tag} />]
          : [],
      )}
    </datalist>
  );
}

/** How the promotion reaches its products: "etiqueta Galletitas" or the product. */
function PromotionTargetBadge({ promotion }: { promotion: PromotionRow }) {
  const { target } = promotion;
  return target.kind === "tag" ? (
    <Badge variant="outline" className="font-normal">
      etiqueta {target.tag}
    </Badge>
  ) : (
    <span className="text-sm">
      {promotion.productName ?? (
        <span className="text-muted-foreground">producto eliminado</span>
      )}
      <span className="block font-mono text-xs text-muted-foreground">
        {target.barcode}
      </span>
    </span>
  );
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
  const promotions = usePromotions();
  return (
    <div className="flex flex-col gap-6">
      <PromotionTagsDatalist promotions={promotions} />
      <ProductForm />
      <ProductList promotions={promotions} />
      <PromotionsCard promotions={promotions} />
      <LegacyImportCard />
    </div>
  );
}

/**
 * The scan-to-edit form at the top of the page: a barcode loads the product
 * it belongs to (or starts a new one), and saving upserts it and returns the
 * focus to the barcode for the next scan.
 */
function ProductForm() {
  const [barcode, setBarcode] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [content, setContent] = useState("");
  const [stock, setStock] = useState("");
  const [ivaRateId, setIvaRateId] = useState(String(DEFAULT_IVA_RATE_ID));
  const [tags, setTags] = useState("");
  /** Barcode whose stored values were loaded into the form by a scan. */
  const [loadedBarcode, setLoadedBarcode] = useState<string | undefined>();
  const barcodeRef = useRef<HTMLInputElement>(null);

  function clearFields() {
    setName("");
    setPrice("");
    setContent("");
    setStock("");
    setIvaRateId(String(DEFAULT_IVA_RATE_ID));
    setTags("");
    setLoadedBarcode(undefined);
  }

  const upsertProduct = useConvexMutation(api.products.upsertProduct);
  const upsert = useMutation({
    // Typed by hand so onSuccess can read the submitted barcode.
    mutationFn: (args: FunctionArgs<typeof api.products.upsertProduct>) =>
      upsertProduct(args),
    onSuccess: (_id, saved) => {
      // The input stays editable while the save is in flight, so the
      // operator may already be on another product: a stale success must
      // not reset that form or steal its focus. The DOM value is read
      // directly because this callback's closure may predate the change.
      const input = barcodeRef.current;
      if (!input || input.value.trim() !== saved.barcode) return;
      // Saving behaves like scanning the same code again: the barcode stays,
      // and dropping the loaded marker makes the lookup refill the form with
      // the values just stored, so the operator sees what was saved. Convex
      // resolves the mutation only after subscribed queries reflect it, so
      // the refill never sees the pre-save product. The received stock was
      // already added, so the delta field starts empty again.
      setStock("");
      setLoadedBarcode(undefined);
      // Back to the scanner with the code selected, so the next scan
      // replaces it instead of appending to it.
      input.focus();
      input.select();
    },
  });
  const receive = useMutation({
    mutationFn: useConvexMutation(api.stock.receiveStock),
  });

  /** The product this barcode would update, if it already exists. */
  const { data: existing } = useQuery(
    convexQuery(
      api.products.productByBarcode,
      barcode.trim() === "" ? "skip" : { barcode: barcode.trim() },
    ),
  );

  /**
   * Loading is driven by the lookup, not by Enter: a scanner sends Enter
   * within milliseconds of the last digit, before the lookup has resolved,
   * so a handler keyed on Enter would still see no product. As soon as the
   * lookup finds the product behind the current barcode, its stored values
   * fill the form so the operator can see the current price and decide
   * whether to change it. `loadedBarcode` makes this a one-time load per
   * scan, so later edits are never clobbered.
   */
  useEffect(() => {
    if (!existing || existing.barcode !== barcode.trim()) return;
    if (loadedBarcode === existing.barcode) return;
    setName(existing.name);
    setPrice(centsToPriceInput(existing.unitPriceCents));
    setContent(contentValueOf(netContentOf(existing)));
    // For an existing product the stock field is a receive delta, not the
    // total, so it starts empty; the current count shows below the form.
    setStock("");
    setIvaRateId(String(existing.ivaRateId ?? DEFAULT_IVA_RATE_ID));
    setTags(tagsValueOf(existing.tags));
    setLoadedBarcode(existing.barcode);
  }, [existing, barcode, loadedBarcode]);

  /**
   * A scanner types the code and sends Enter. Enter must not submit the
   * half-filled form, and the cursor must stay here: the operator scans one
   * product after another just to check prices, so a jump to another field
   * would send the next scan into the wrong input. Selecting the code makes
   * the next scan replace it instead of appending to it.
   */
  function handleBarcodeEnter(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.currentTarget.select();
  }

  const priceCents = parsePriceToCents(price);
  const netContent = parseContent(content);
  const stockInput = parseStock(stock);
  /** For an existing product the field is a receive delta, so 0 says nothing. */
  const stockInvalid =
    stockInput === "invalid" || (existing !== undefined && stockInput === 0);
  const parsedTags = parseTags(tags);
  const canSave =
    barcode.trim() !== "" &&
    name.trim() !== "" &&
    priceCents !== undefined &&
    netContent !== "invalid" &&
    !stockInvalid &&
    parsedTags !== "invalid";

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    // canSave already rules out an invalid content (TS narrows through it).
    if (!canSave || upsert.isPending) return;
    upsert.mutate({
      barcode: barcode.trim(),
      name: name.trim(),
      unitPriceCents: priceCents!,
      ivaRateId: Number(ivaRateId),
      netContent,
      tags: parsedTags,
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
          existe, el formulario se carga con sus datos para que veas el
          precio actual y decidas si cambiarlo; el cursor se queda en el
          código, así podés seguir escaneando un producto tras otro. Si no
          existe, completá el nombre y el precio para crearlo. Guardar un
          código existente lo actualiza en lugar de
          duplicarlo; al guardar, el formulario vuelve a mostrar el producto
          con los datos guardados y el código queda seleccionado para el
          siguiente escaneo. El precio es final
          (IVA incluido); la alícuota solo se usa para discriminar el IVA en
          Facturas A y B. El contenido es opcional: si lo cargás (&ldquo;500
          g&rdquo;, &ldquo;1,5 kg&rdquo;, &ldquo;900 ml&rdquo;, &ldquo;2,25
          L&rdquo;, &ldquo;12 u&rdquo;), el catálogo y las etiquetas de
          góndola muestran el contenido y el precio por kilo, por litro o por
          unidad. Si el nombre ya lo dice (&ldquo;Yerba mate 1kg&rdquo;,
          &ldquo;Aceite 900 ml&rdquo;, &ldquo;Cerveza 6x473ml&rdquo;,
          &ldquo;Huevos x12&rdquo;), el campo se completa solo mientras no lo
          escribas a mano. Los descuentos se cargan en
          &ldquo;Promociones&rdquo;, más abajo: una promoción apunta a un
          producto o a una etiqueta. Las etiquetas (&ldquo;Galletitas, Marca
          X&rdquo;) agrupan productos: la promoción de una etiqueta vale para
          todos los que la llevan y el ticket combina sus unidades, así el
          cliente arma el 2x1 o el pack mezclando sabores. El stock es opcional: dejá el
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_2fr_1fr_7rem_5rem_auto_auto] sm:items-end">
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
                  placeholder="Yerba mate 1kg"
                  value={name}
                  onChange={(event) => {
                    followName(name, event.target.value, content, setContent);
                    setName(event.target.value);
                  }}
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
                <FieldLabel htmlFor="content">Contenido</FieldLabel>
                <Input
                  id="content"
                  autoComplete="off"
                  placeholder={CONTENT_PLACEHOLDER}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  aria-invalid={netContent === "invalid"}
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
                <FieldLabel htmlFor="product-tags">
                  Etiquetas (separadas por coma)
                </FieldLabel>
                <Input
                  id="product-tags"
                  autoComplete="off"
                  list={PROMOTION_TAGS_LIST_ID}
                  placeholder="Galletitas, Marca X"
                  value={tags}
                  onChange={(event) => setTags(event.target.value)}
                  aria-invalid={parsedTags === "invalid"}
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

/** Products per page of the catalog list. */
const PAGE_SIZE = 50;
/** Mirrors products.SEARCH_LIMIT: past this many hits the term needs refining. */
const SEARCH_LIMIT = 50;

/**
 * The catalog is browsed a page at a time and searched on the server: a
 * migrated catalog has tens of thousands of products, far too many to send
 * to the browser or to filter and render on every keystroke.
 */
function ProductList({ promotions }: { promotions: PromotionRow[] }) {
  const [filter, setFilter] = useState("");
  const term = useDebounced(filter.trim(), 250);
  const searching = term !== "";
  const remove = useMutation({
    mutationFn: useConvexMutation(api.products.removeProduct),
  });
  const seed = useMutation({
    mutationFn: useConvexMutation(api.products.seedDemoProducts),
  });
  const page = usePaginatedQuery(
    api.products.listProducts,
    searching ? "skip" : {},
    { initialNumItems: PAGE_SIZE },
  );
  const { data: hits } = useQuery(
    convexQuery(api.products.searchProducts, searching ? { term } : "skip"),
  );

  // Undefined while the first page or a new search term is in flight. The
  // card (and the search input, with its focus) stays mounted meanwhile.
  const visible = searching ? hits : page.results;
  const loading = visible === undefined;
  const empty = !searching && page.status === "Exhausted" && page.results.length === 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Catálogo</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!empty && (
          <Input
            placeholder="Buscar por nombre o inicio del código…"
            aria-label="Buscar en el catálogo"
            className="sm:max-w-xs"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        {searching && visible?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Ningún producto coincide con «{term}».
          </p>
        )}
        {searching && visible !== undefined && visible.length >= SEARCH_LIMIT && (
          <p className="text-sm text-muted-foreground">
            Se muestran los primeros {SEARCH_LIMIT} resultados; afiná la
            búsqueda para ver el resto.
          </p>
        )}
        {loading ? (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        ) : empty ? (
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
                <TableHead className="text-right">Contenido</TableHead>
                <TableHead className="text-right">Stock</TableHead>
                <TableHead className="text-right">Promoción</TableHead>
                <TableHead className="text-right">IVA</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((product) => (
                <ProductRow
                  key={product._id}
                  product={product}
                  promotions={promotions}
                  onDelete={() => remove.mutate({ id: product._id })}
                  deleting={remove.isPending}
                />
              ))}
            </TableBody>
          </Table>
        )}
        {!searching && page.status === "CanLoadMore" && (
          <div>
            <Button variant="outline" onClick={() => page.loadMore(PAGE_SIZE)}>
              Cargar más
            </Button>
          </div>
        )}
        {!searching && page.status === "LoadingMore" && (
          <p className="text-sm text-muted-foreground">Cargando…</p>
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

/** One catalog line, with an inline editor behind the pencil button. */
function ProductRow({
  product,
  promotions,
  onDelete,
  deleting,
}: {
  product: Doc<"products">;
  promotions: PromotionRow[];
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
  const [tags, setTags] = useState(tagsValueOf(product.tags));
  const [stock, setStock] = useState(stockValueOf(product.stockQuantity));
  const [content, setContent] = useState(
    contentValueOf(netContentOf(product)),
  );

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.products.upsertProduct),
    onSuccess: () => setEditing(false),
  });

  const priceCents = parsePriceToCents(price);
  const netContent = parseContent(content);
  const stockInput = parseStock(stock);
  /** An untouched field must not correct stock a concurrent sale moved. */
  const stockDirty = stock !== stockValueOf(product.stockQuantity);
  const parsedTags = parseTags(tags);
  const canSave =
    name.trim() !== "" &&
    priceCents !== undefined &&
    netContent !== "invalid" &&
    stockInput !== "invalid" &&
    parsedTags !== "invalid";

  if (!editing) {
    // What the register would sell it with: the promotion targeting it,
    // a legacy own discount, or a promotion reached through its tags.
    const applied = applyPromotions(product, promotions);
    const promotion =
      applied.promotionId === undefined
        ? undefined
        : promotions.find((candidate) => candidate.id === applied.promotionId);
    return (
      <TableRow>
        <TableCell className="font-mono">{product.barcode}</TableCell>
        <TableCell className="font-medium">
          {product.name}
          {product.tags !== undefined && product.tags.length > 0 && (
            <span className="mt-1 flex flex-wrap gap-1">
              {product.tags.map((tag) => (
                <Badge key={tag} variant="outline" className="font-normal">
                  {tag}
                </Badge>
              ))}
            </span>
          )}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          {formatCents(product.unitPriceCents)}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          <ContentCell product={product} />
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
          {applied.discount ? (
            <>
              <Badge variant="secondary">
                {discountLabel(applied.discount)}
              </Badge>
              <span className="block text-xs text-muted-foreground">
                {promotion ? promotion.name : "descuento anterior, sin convertir"}
              </span>
              {applied.globalDiscountApplies === false && (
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
                setContent(contentValueOf(netContentOf(product)));
                setStock(stockValueOf(product.stockQuantity));
                setIvaRateId(String(product.ivaRateId ?? DEFAULT_IVA_RATE_ID));
                setTags(tagsValueOf(product.tags));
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
          onChange={(event) => {
            followName(name, event.target.value, content, setContent);
            setName(event.target.value);
          }}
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
          className="min-w-24 text-right"
          placeholder="—"
          value={content}
          aria-label={`Contenido de ${product.barcode}`}
          onChange={(event) => setContent(event.target.value)}
          aria-invalid={netContent === "invalid"}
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
          <span className="text-xs text-muted-foreground">Etiquetas:</span>
          <Input
            list={PROMOTION_TAGS_LIST_ID}
            placeholder="Galletitas, Marca X"
            value={tags}
            aria-label={`Etiquetas de ${product.barcode}`}
            onChange={(event) => setTags(event.target.value)}
            aria-invalid={parsedTags === "invalid"}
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
                stockInput === "invalid" ||
                netContent === "invalid" ||
                parsedTags === "invalid"
              ) {
                return;
              }
              upsert.mutate({
                barcode: product.barcode,
                name: name.trim(),
                unitPriceCents: priceCents!,
                ivaRateId: Number(ivaRateId),
                netContent,
                tags: parsedTags,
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

/**
 * Products per importProducts call. Must not exceed the mutation's own
 * limit; smaller slices keep each request well under Convex's size caps and
 * make the progress counter move.
 */
const IMPORT_BATCH_SIZE = 500;

/**
 * One-time migration from the previous point-of-sale system: the cashier
 * picks its ARTICULOS.DBF, sees what the file contains and confirms. The
 * file is parsed in the browser and sent in slices, so a failure midway
 * leaves a partially imported catalog that a second run completes.
 */
type PromotionTargetKind = PromotionTarget["kind"];

const promotionTargetItems: { value: PromotionTargetKind; label: string }[] = [
  { value: "tag", label: "Etiqueta" },
  { value: "product", label: "Un producto (código)" },
];

/** Products per migrateProductDiscounts call. */
const MIGRATION_PAGE_SIZE = 500;

/**
 * The promotions, the only place a discount lives: one rule per target, a
 * tag (every product that carries it) or a single product. The form at the
 * top creates one or, after the pencil, edits an existing one; the list
 * shows them by name. The button at the bottom converts discounts stored on
 * products by the previous version into product promotions.
 */
function PromotionsCard({ promotions }: { promotions: PromotionRow[] }) {
  const [editingId, setEditingId] = useState<Id<"promotions"> | undefined>();
  const [name, setName] = useState("");
  const [targetKind, setTargetKind] = useState<PromotionTargetKind>("tag");
  const [targetValue, setTargetValue] = useState("");
  const [discountKind, setDiscountKind] = useState<DiscountKind>("nForM");
  const [discountValue, setDiscountValue] = useState("");
  const [globalApplies, setGlobalApplies] = useState("yes");

  function reset() {
    setEditingId(undefined);
    setName("");
    setTargetKind("tag");
    setTargetValue("");
    setDiscountKind("nForM");
    setDiscountValue("");
    setGlobalApplies("yes");
  }

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.promotions.upsertPromotion),
    onSuccess: reset,
  });
  const remove = useMutation({
    mutationFn: useConvexMutation(api.promotions.removePromotion),
    onSuccess: (_result, variables: { id: Id<"promotions"> }) => {
      if (variables.id === editingId) reset();
    },
  });
  const migratePage = useConvexMutation(api.promotions.migrateProductDiscounts);
  const migrate = useMutation({
    mutationFn: async () => {
      let converted = 0;
      let cursor: string | null = null;
      do {
        const page: {
          converted: number;
          isDone: boolean;
          continueCursor: string;
        } = await migratePage({
          paginationOpts: { numItems: MIGRATION_PAGE_SIZE, cursor },
        });
        converted += page.converted;
        cursor = page.isDone ? null : page.continueCursor;
      } while (cursor !== null);
      return converted;
    },
  });

  // A promotion for a tag prices many products, so the rule is checked for
  // shape only; the server checks a product-targeted one against the
  // product's price and reports the reason.
  const discount = parseDiscount(discountKind, discountValue, undefined);
  const target = targetValue.trim();
  const canSave =
    name.trim() !== "" &&
    name.trim().length <= PROMOTION_NAME_MAX_LENGTH &&
    target !== "" &&
    (targetKind !== "tag" || target.length <= TAG_MAX_LENGTH) &&
    discount !== "invalid";

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    // canSave already rules out an invalid rule (TS narrows through it).
    if (!canSave || upsert.isPending) return;
    upsert.mutate({
      ...(editingId ? { id: editingId } : {}),
      name: name.trim(),
      target:
        targetKind === "tag"
          ? { kind: "tag", tag: target }
          : { kind: "product", barcode: target },
      discount,
      globalDiscountApplies: globalApplies === "no" ? false : undefined,
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Promociones</CardTitle>
        <CardDescription>
          Acá se cargan todos los descuentos. Una promoción apunta a un
          producto (por su código) o a una etiqueta: &ldquo;2 x $4.500&rdquo;
          para la etiqueta &ldquo;Galletitas&rdquo; deja al cliente combinar
          cualquiera de los sabores que la lleven. Cada producto y cada
          etiqueta admiten una sola promoción; la del producto le gana a la
          de sus etiquetas, y entre etiquetas vale la primera del producto.
          Un precio de oferta o un pack de una etiqueta que no quede por
          debajo del precio de lista de un producto no se aplica a ese
          producto. &ldquo;Aplica desc. global&rdquo; decide si el descuento
          de todo el ticket (por ejemplo, por pago en efectivo) se suma a la
          promoción.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={onSubmit}>
          <FieldGroup>
            {editingId && (
              <p className="text-sm text-muted-foreground">
                Editando{" "}
                <span className="font-medium">
                  {promotions.find((p) => p.id === editingId)?.name}
                </span>
                .
              </p>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:items-end">
              <Field>
                <FieldLabel htmlFor="promotion-name">Nombre</FieldLabel>
                <Input
                  id="promotion-name"
                  autoComplete="off"
                  maxLength={PROMOTION_NAME_MAX_LENGTH}
                  placeholder="Galletitas 2 x $4.500"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel>Aplica a</FieldLabel>
                <Select
                  items={promotionTargetItems}
                  value={targetKind}
                  onValueChange={(next) => {
                    setTargetKind(next as PromotionTargetKind);
                    setTargetValue("");
                  }}
                >
                  <SelectTrigger
                    className="w-full"
                    aria-label="A qué aplica la promoción"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {promotionTargetItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="promotion-target">
                  {targetKind === "tag" ? "Etiqueta" : "Código de barras"}
                </FieldLabel>
                <Input
                  id="promotion-target"
                  autoComplete="off"
                  inputMode={targetKind === "tag" ? "text" : "numeric"}
                  maxLength={targetKind === "tag" ? TAG_MAX_LENGTH : undefined}
                  placeholder={targetKind === "tag" ? "Galletitas" : "7790001000103"}
                  value={targetValue}
                  onChange={(event) => setTargetValue(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel>Descuento</FieldLabel>
                <DiscountKindSelect
                  value={discountKind}
                  onChange={(kind) => {
                    setDiscountKind(kind);
                    setDiscountValue("");
                  }}
                  ariaLabel="Tipo de descuento de la promoción"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="promotion-value">
                  {discountValueMeta[discountKind].label}
                </FieldLabel>
                <Input
                  id="promotion-value"
                  inputMode={discountKind === "price" ? "decimal" : "text"}
                  autoComplete="off"
                  placeholder={discountValueMeta[discountKind].placeholder}
                  value={discountValue}
                  onChange={(event) => setDiscountValue(event.target.value)}
                  aria-invalid={discountValue !== "" && discount === "invalid"}
                />
              </Field>
              <Field>
                <FieldLabel>Aplica desc. global</FieldLabel>
                <GlobalDiscountSelect
                  value={globalApplies}
                  onChange={setGlobalApplies}
                  ariaLabel="Aplica el descuento global del ticket a la promoción"
                />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" disabled={!canSave || upsert.isPending}>
                  {editingId ? "Guardar" : "Agregar"}
                </Button>
                {editingId && (
                  <Button type="button" variant="outline" onClick={reset}>
                    Cancelar
                  </Button>
                )}
              </div>
            </div>
            {upsert.isError && (
              <p className="text-sm text-destructive">
                {(upsert.error as Error).message}
              </p>
            )}
          </FieldGroup>
        </form>
        {promotions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay promociones.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>Aplica a</TableHead>
                <TableHead className="text-right">Descuento</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {promotions.map((promotion) => (
                <TableRow key={promotion.id}>
                  <TableCell className="font-medium">{promotion.name}</TableCell>
                  <TableCell>
                    <PromotionTargetBadge promotion={promotion} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Badge variant="secondary">
                      {discountLabel(promotion.discount)}
                    </Badge>
                    {promotion.globalDiscountApplies === false && (
                      <span className="block text-xs text-muted-foreground">
                        sin desc. global
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Editar ${promotion.name}`}
                        onClick={() => {
                          setEditingId(promotion.id as Id<"promotions">);
                          setName(promotion.name);
                          setTargetKind(promotion.target.kind);
                          setTargetValue(
                            promotion.target.kind === "tag"
                              ? promotion.target.tag
                              : promotion.target.barcode,
                          );
                          setDiscountKind(promotion.discount.kind);
                          setDiscountValue(discountValueOf(promotion.discount));
                          setGlobalApplies(
                            promotion.globalDiscountApplies === false
                              ? "no"
                              : "yes",
                          );
                        }}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Eliminar ${promotion.name}`}
                        disabled={remove.isPending}
                        onClick={() =>
                          remove.mutate({ id: promotion.id as Id<"promotions"> })
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {remove.isError && (
          <p className="text-sm text-destructive">
            {(remove.error as Error).message}
          </p>
        )}
        <div className="flex flex-col items-start gap-2 border-t pt-4">
          <p className="text-sm text-muted-foreground">
            La versión anterior guardaba el descuento en cada producto. Esos
            descuentos siguen valiendo en la caja hasta que se conviertan en
            promociones de un producto; la conversión recorre todo el catálogo
            y se puede repetir sin efecto.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={migrate.isPending}
            onClick={() => migrate.mutate()}
          >
            {migrate.isPending
              ? "Convirtiendo…"
              : "Convertir descuentos de productos en promociones"}
          </Button>
          {migrate.isSuccess && (
            <p className="text-sm text-muted-foreground">
              {migrate.data === 0
                ? "No había descuentos por convertir."
                : `Se convirtieron ${migrate.data} descuentos en promociones.`}
            </p>
          )}
          {migrate.isError && (
            <p className="text-sm text-destructive">
              {(migrate.error as Error).message}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function LegacyImportCard() {
  const importBatch = useConvexMutation(api.products.importProducts);
  const fileRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<
    { fileName: string; catalog: LegacyCatalog } | undefined
  >();
  const [parseError, setParseError] = useState<string | undefined>();
  const [importStock, setImportStock] = useState(true);
  const [progress, setProgress] = useState<
    { done: number; total: number } | undefined
  >();
  const [result, setResult] = useState<
    { created: number; updated: number; discountsCleared: number } | undefined
  >();
  const [importError, setImportError] = useState<string | undefined>();

  async function onFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setParsed(undefined);
    setParseError(undefined);
    setResult(undefined);
    setImportError(undefined);
    if (!file) return;
    try {
      const catalog = parseLegacyCatalog(await file.arrayBuffer());
      setParsed({ fileName: file.name, catalog });
    } catch (error) {
      setParseError((error as Error).message);
    }
  }

  async function runImport() {
    if (!parsed || progress) return;
    const products = importStock
      ? parsed.catalog.products
      : parsed.catalog.products.map(({ stockQuantity: _, ...rest }) => rest);
    const totals = { created: 0, updated: 0, discountsCleared: 0 };
    setImportError(undefined);
    setResult(undefined);
    setProgress({ done: 0, total: products.length });
    try {
      for (let i = 0; i < products.length; i += IMPORT_BATCH_SIZE) {
        const batch = products.slice(i, i + IMPORT_BATCH_SIZE);
        const { created, updated, discountsCleared } = await importBatch({
          products: batch,
        });
        totals.created += created;
        totals.updated += updated;
        totals.discountsCleared += discountsCleared;
        setProgress({ done: i + batch.length, total: products.length });
      }
      setResult(totals);
      setParsed(undefined);
      if (fileRef.current) fileRef.current.value = "";
    } catch (error) {
      setImportError((error as Error).message);
    } finally {
      setProgress(undefined);
    }
  }

  const catalog = parsed?.catalog;
  const withStock =
    catalog?.products.filter((p) => p.stockQuantity !== undefined).length ?? 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Importar del sistema anterior</CardTitle>
        <CardDescription>
          Elegí el archivo <span className="font-mono">ARTICULOS.DBF</span>{" "}
          del sistema anterior para cargar su lista de artículos. Se importan
          el código de barras, el nombre largo, el precio de venta, la
          alícuota de IVA y, si querés, el stock. Un código que ya existe en
          este catálogo actualiza nombre, precio e IVA y conserva su descuento
          y su stock; el resto se crea. Se puede repetir sin duplicar.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Field className="sm:max-w-sm">
          <FieldLabel htmlFor="legacy-file">Archivo ARTICULOS.DBF</FieldLabel>
          <Input
            id="legacy-file"
            ref={fileRef}
            type="file"
            accept=".dbf,.DBF"
            disabled={progress !== undefined}
            onChange={onFileChange}
          />
        </Field>
        {parseError && <p className="text-sm text-destructive">{parseError}</p>}
        {parsed && catalog && (
          <div className="flex flex-col gap-3 text-sm">
            <p>
              <span className="font-medium tabular-nums">
                {catalog.products.length}
              </span>{" "}
              productos listos para importar de{" "}
              <span className="font-mono">{parsed.fileName}</span> (
              {catalog.total} filas en el archivo).
            </p>
            <ul className="list-disc pl-5 text-muted-foreground tabular-nums">
              {catalog.deleted > 0 && (
                <li>{catalog.deleted} borrados en el sistema anterior: se omiten.</li>
              )}
              {catalog.duplicates > 0 && (
                <li>
                  {catalog.duplicates} códigos repetidos: se conserva la fila
                  modificada más recientemente.
                </li>
              )}
              {catalog.withoutIva > 0 && (
                <li>
                  {catalog.withoutIva} sin alícuota de IVA cargada: se importan
                  al 21%.
                </li>
              )}
              {catalog.weighed > 0 && (
                <li>
                  {catalog.weighed} vendidos por peso: el precio por kilo queda
                  como precio unitario.
                </li>
              )}
              {catalog.negativeStock > 0 && (
                <li>{catalog.negativeStock} con stock negativo en el sistema anterior.</li>
              )}
              {catalog.invalid.length > 0 && (
                <li>
                  {catalog.invalid.length} no se importan:{" "}
                  {catalog.invalid
                    .slice(0, 5)
                    .map((row) => `${row.barcode || row.name} (${row.reason})`)
                    .join(", ")}
                  {catalog.invalid.length > 5 && "…"}
                </li>
              )}
            </ul>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={importStock}
                disabled={progress !== undefined}
                onChange={(event) => setImportStock(event.target.checked)}
              />
              Importar el stock del sistema anterior ({withStock} productos
              con existencias distintas de cero; el resto queda sin control de
              stock)
            </label>
            <div>
              <Button onClick={runImport} disabled={progress !== undefined}>
                {progress
                  ? `Importando ${progress.done} / ${progress.total}…`
                  : `Importar ${catalog.products.length} productos`}
              </Button>
            </div>
          </div>
        )}
        {result && (
          <p className="text-sm">
            Importación terminada: {result.created} productos creados y{" "}
            {result.updated} actualizados.
            {result.discountsCleared > 0 &&
              ` Se quitaron ${result.discountsCleared} descuentos que ya no quedaban por debajo del precio de lista nuevo.`}
          </p>
        )}
        {importError && (
          <p className="text-sm text-destructive">
            {importError} Los productos ya enviados quedaron guardados; volvé a
            elegir el archivo e importá de nuevo para completar el resto.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
