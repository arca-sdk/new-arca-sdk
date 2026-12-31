import { useEffect, useId, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated, usePaginatedQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { Pencil, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  catalogPriceText,
  isScaleAmountKey,
  keptOnScaleLabel,
  sellsByScaleLabel,
  type ScaleTemplate,
} from "#/lib/barcodes.ts";
import { GlobalDiscountSelect } from "#/components/global-discount-select.tsx";
import { errorMessage, posErrorOf } from "#/lib/errors";
import { parseLegacyCatalog, type LegacyCatalog } from "#/lib/legacy-catalog";
import { formatMarginPercent, profitMarginOf } from "#/lib/margin.ts";
import { netContentOf } from "#/lib/net-content.ts";
import { QueryError, QueryPending } from "@arca-sdk/reports/components/query-error";
import { useDebounced } from "#/lib/use-debounced.ts";
import {
  ProductImageField,
  ProductImagePicker,
  uploadProductImage,
} from "#/components/product-image-field.tsx";
import { PRODUCT_DESCRIPTION_MAX_LENGTH } from "#/lib/store.ts";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import { DiscardChangesDialog } from "@arca-sdk/ui/components/discard-changes-dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import { Separator } from "@arca-sdk/ui/components/separator";
import { Textarea } from "@arca-sdk/ui/components/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@arca-sdk/ui/components/sheet";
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
  IVA_RATES,
  ivaRateLabel,
  pricePerReferenceUnitCents,
  type Promotion,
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
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  /** The trigger's id, for a visible label to point at. */
  id?: string;
}) {
  return (
    <Select
      items={ivaItems}
      value={value}
      onValueChange={(next) => onChange(next as string)}
    >
      <SelectTrigger id={id} className="w-full" aria-label={ariaLabel}>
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

/** The price field text for a stored price; empty for an article without one. */
function priceValueOf(product: Doc<"products">): string {
  return sellsByScaleLabel(product)
    ? ""
    : centsToPriceInput(product.unitPriceCents);
}

/**
 * The price a field saves, or undefined when it can't be saved. An article
 * whose scale labels bring the amount (`scaleKey`, see isScaleAmountKey)
 * saves no price (zero), whatever the locked field held; any other needs
 * one.
 */
function priceToSave(raw: string, scaleKey: boolean): number | undefined {
  if (scaleKey) return 0;
  return parsePriceToCents(raw);
}

/** Empty → no cost loaded; otherwise an amount above zero, typed like a price. */
function parseCost(raw: string): number | undefined | "invalid" {
  if (raw.trim() === "") return undefined;
  return parsePriceToCents(raw) ?? "invalid";
}

/** The cost field text for a stored cost; empty when none is loaded. */
function costValueOf(costPriceCents: number | undefined): string {
  return costPriceCents === undefined ? "" : centsToPriceInput(costPriceCents);
}

/** Red for a product that sells below its cost. */
function marginClassOf(profitCents: number): string {
  return profitCents < 0 ? "text-destructive" : "text-muted-foreground";
}

/**
 * What the price and the cost typed in a form leave per unit, while both
 * read as amounts: "Ganancia por unidad: $ 40,00 · margen 40% · recargo
 * 66,7%". The markup shows here only, where a price is set from its cost.
 */
function MarginNote({
  unitPriceCents,
  costPriceCents,
}: {
  unitPriceCents: number | undefined;
  costPriceCents: number | undefined | "invalid";
}) {
  if (unitPriceCents === undefined || costPriceCents === "invalid") return null;
  const margin = profitMarginOf({ unitPriceCents, costPriceCents });
  if (!margin) return null;
  return (
    <p className={`text-sm tabular-nums ${marginClassOf(margin.profitCents)}`}>
      Ganancia por unidad: {formatCents(margin.profitCents)} · margen{" "}
      {formatMarginPercent(margin.marginPercent)}
      {margin.markupPercent !== undefined &&
        ` · recargo ${formatMarginPercent(margin.markupPercent)}`}
    </p>
  );
}

/**
 * "margen 40%" under a price of the catalog list, for a product with a
 * cost and a price of its own. A tenth column for the cost would push the
 * row's buttons out of the card, so the cost and the profit are its tooltip.
 */
function MarginLine({ product }: { product: Doc<"products"> }) {
  const margin = profitMarginOf(product);
  if (!margin || product.costPriceCents === undefined) return null;
  return (
    <span
      className={`block text-xs ${marginClassOf(margin.profitCents)}`}
      title={`Costo ${formatCents(product.costPriceCents)} · ganancia ${formatCents(margin.profitCents)}`}
    >
      margen {formatMarginPercent(margin.marginPercent)}
    </span>
  );
}

/** The locked price field's text on a code whose scale labels bring the amount. */
const SCALE_PRICE_PLACEHOLDER = "Balanza";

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

/** "500 g · $ 100,00/kg" for the catalog list (no price per kilo without a price). */
function ContentCell({ product }: { product: Doc<"products"> }) {
  const content = netContentOf(product);
  if (content === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <>
      {formatNetContent(content)}
      {!sellsByScaleLabel(product) && (
        <span className="block text-xs text-muted-foreground">
          {formatCents(
            pricePerReferenceUnitCents(product.unitPriceCents, content),
          )}
          /{referenceUnitLabel(content.unit)}
        </span>
      )}
    </>
  );
}

const MOVEMENT_LABELS: Record<Doc<"stockMovements">["reason"], string> = {
  initial: "Stock inicial",
  received: "Recepción",
  sale: "Venta",
  return: "Devolución",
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

/** The select value for "no promotion" (a Convex id never equals it). */
const NO_PROMOTION = "none";

/**
 * The promotion a product belongs to, picked from the ones that exist: a
 * promotion is created on the Promociones page, never from here, so the
 * product editor can only choose among them (or none).
 */
function PromotionSelect({
  value,
  onChange,
  promotions,
  ariaLabel,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  promotions: Promotion[];
  ariaLabel?: string;
  /** The trigger's id, for a visible label to point at. */
  id?: string;
}) {
  const items = [
    { value: NO_PROMOTION, label: "Sin promoción" },
    ...promotions.map((promotion) => ({
      value: promotion.id,
      label: `${promotion.name} · ${discountLabel(promotion.discount)}`,
    })),
  ];
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => onChange(next as string)}
    >
      <SelectTrigger id={id} className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The select value for a stored membership: the id, or "none" — also for
 * an id the list does not have (a promotion deleted while its members were
 * being cleared), which sells at list price and must not block the save.
 */
function promotionValueOf(
  promotionId: Id<"promotions"> | undefined,
  promotions: Promotion[],
): string {
  return promotionId !== undefined &&
    promotions.some((promotion) => promotion.id === promotionId)
    ? promotionId
    : NO_PROMOTION;
}

/** The mutation argument for a select value: `null` clears, an id sets. */
function promotionArgOf(value: string): Id<"promotions"> | null {
  return value === NO_PROMOTION ? null : (value as Id<"promotions">);
}

/** The "Aplica desc. global" select value for a stored product. */
function globalAppliesValueOf(product: Doc<"products">): string {
  return product.globalDiscountApplies === false ? "no" : "yes";
}

const publishedItems = [
  { value: "yes", label: "Sí" },
  { value: "no", label: "No" },
];

/** "Publicado en la tienda": whether the online store lists the product. */
function PublishedSelect({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={publishedItems}
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(next as string)}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {publishedItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Which products the business's online store lists (see stores.catalog);
 * undefined when it has no store, which hides every store field.
 */
type StoreCatalog = "published" | "all" | undefined;

/** The product editor's fields as they open for a stored product. */
function editorValuesOf(product: Doc<"products">, promotions: Promotion[]) {
  return {
    name: product.name,
    price: priceValueOf(product),
    cost: costValueOf(product.costPriceCents),
    content: contentValueOf(netContentOf(product)),
    stock: stockValueOf(product.stockQuantity),
    ivaRateId: String(product.ivaRateId ?? DEFAULT_IVA_RATE_ID),
    promotionId: promotionValueOf(product.promotionId, promotions),
    globalApplies: globalAppliesValueOf(product),
    published: product.storePublished ? "yes" : "no",
    description: product.description ?? "",
  };
}

type EditorValues = ReturnType<typeof editorValuesOf>;

/** A product open in the editor, with its fields as typed so far. */
type EditorDraft = {
  product: Doc<"products">;
  /** The fields as the editor opened, to tell whether any was changed. */
  opened: EditorValues;
  values: EditorValues;
  /**
   * Whether the stock field was typed in: only then is it a counted total
   * to correct to. Its value can't tell. A sale elsewhere moves the stock
   * while the field keeps the count it opened with, and a count typed back
   * to that same number is still a correction.
   */
  stockEdited: boolean;
};

function CatalogPage() {
  return (
    /* The queries and mutations need the Clerk identity on the Convex socket. */
    <Authenticated>
      <Catalog />
    </Authenticated>
  );
}

function Catalog() {
  // Start the first page alongside the editor prerequisites.
  const list = useProductList();
  // The promotion selects fill from the list, and the form loads a scanned
  // product's promotion into one, so nothing renders until the list is
  // here: a form loaded against an empty list would show (and, on save,
  // store) "sin promoción" for a product that has one.
  const promotionsQuery = useQuery(
    convexQuery(api.promotions.listPromotions, {}),
  );
  // Likewise the layouts: they say which codes may be saved without a
  // price, so an editor opened before them would ask for one.
  const templatesQuery = useQuery(
    convexQuery(api.settings.getScaleTemplates, {}),
  );
  // The online store's fields show only for a business that has a store,
  // and the form must not grow them under the operator's hands.
  const storeQuery = useQuery(convexQuery(api.store.getStore, {}));
  const promotions = promotionsQuery.data;
  const scaleTemplates = templatesQuery.data;
  const store = storeQuery.data;
  if (
    promotions === undefined ||
    scaleTemplates === undefined ||
    store === undefined
  ) {
    return (
      <QueryPending
        queries={[promotionsQuery, templatesQuery, storeQuery]}
        message="No se pudo cargar el catálogo."
      />
    );
  }
  const storeCatalog = store?.catalog;
  return (
    <div className="flex flex-col gap-6">
      <ProductForm
        promotions={promotions}
        scaleTemplates={scaleTemplates}
        storeCatalog={storeCatalog}
      />
      <ProductList
        list={list}
        promotions={promotions}
        scaleTemplates={scaleTemplates}
        storeCatalog={storeCatalog}
      />
      <LegacyImportCard />
      <LegacyWeightCard />
    </div>
  );
}

/**
 * The scan-to-edit form at the top of the page: a barcode loads the product
 * it belongs to (or starts a new one), and saving upserts it and returns the
 * focus to the barcode for the next scan.
 */
function ProductForm({
  promotions,
  scaleTemplates,
  storeCatalog,
}: {
  promotions: Promotion[];
  scaleTemplates: ScaleTemplate[];
  storeCatalog: StoreCatalog;
}) {
  const fieldId = useId();
  const { orgId } = Route.useRouteContext();
  const [barcode, setBarcode] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [cost, setCost] = useState("");
  const [content, setContent] = useState("");
  const [stock, setStock] = useState("");
  const [ivaRateId, setIvaRateId] = useState(String(DEFAULT_IVA_RATE_ID));
  const [promotionId, setPromotionId] = useState(NO_PROMOTION);
  const [globalApplies, setGlobalApplies] = useState("yes");
  /**
   * Whether the operator picked "Aplica desc. global": only then does the
   * save send it, so a save that beats the product lookup (the select still
   * on its default) never clears a stored opt-out.
   */
  const [globalAppliesPicked, setGlobalAppliesPicked] = useState(false);
  /** "Publicado en la tienda"; sent only once picked, like globalApplies. */
  const [published, setPublished] = useState("no");
  const [publishedPicked, setPublishedPicked] = useState(false);
  /** A picture to upload once the save gives the product its id. */
  const [imageFile, setImageFile] = useState<File>();
  /** Why the last save's picture did not upload; the product did save. */
  const [imageError, setImageError] = useState<string>();
  /** Barcode whose stored values were loaded into the form by a scan. */
  const [loadedBarcode, setLoadedBarcode] = useState<string | undefined>();
  const barcodeRef = useRef<HTMLInputElement>(null);

  function clearFields() {
    setName("");
    setPrice("");
    setCost("");
    setContent("");
    setStock("");
    setIvaRateId(String(DEFAULT_IVA_RATE_ID));
    setPromotionId(NO_PROMOTION);
    setGlobalApplies("yes");
    setGlobalAppliesPicked(false);
    setPublished("no");
    setPublishedPicked(false);
    setImageFile(undefined);
    setImageError(undefined);
    setLoadedBarcode(undefined);
  }

  const upsertProduct = useConvexMutation(api.products.upsertProduct);
  const upsert = useMutation({
    // Typed by hand so onSuccess can read the submitted barcode. The
    // picture goes up once the product exists, since its id names the
    // file; a failed upload leaves the product saved and says so.
    mutationFn: async ({
      args,
      image,
    }: {
      args: FunctionArgs<typeof api.products.upsertProduct>;
      image?: File;
    }) => {
      const productId = await upsertProduct(args);
      if (!image) return { imageError: undefined };
      try {
        await uploadProductImage(orgId, productId, image);
        return { imageError: undefined };
      } catch (error) {
        return {
          imageError: error instanceof Error ? error.message : String(error),
        };
      }
    },
    onSuccess: (result, { args: saved, image }) => {
      // The picture is done with (uploaded or reported), unless the
      // operator already picked another one for the next save.
      if (image) setImageFile((current) => (current === image ? undefined : current));
      setImageError(result.imageError);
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

  // A scanner commits with Enter. A manually typed code settles after a
  // pause. While it changes, even a previous "not found" cannot enable Save.
  const code = barcode.trim();
  const settledCode = useDebounced(code, 100);
  const [submittedCode, setSubmittedCode] = useState("");
  const ready = code !== "" && (code === submittedCode || code === settledCode);
  const lookup = useQuery(
    convexQuery(api.products.productByBarcode, ready ? { barcode: code } : "skip"),
  );
  const existing = ready && !lookup.isError ? lookup.data : undefined;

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
    setPrice(priceValueOf(existing));
    setCost(costValueOf(existing.costPriceCents));
    setContent(contentValueOf(netContentOf(existing)));
    // For an existing product the stock field is a receive delta, not the
    // total, so it starts empty; the current count shows below the form.
    setStock("");
    setIvaRateId(String(existing.ivaRateId ?? DEFAULT_IVA_RATE_ID));
    setPromotionId(promotionValueOf(existing.promotionId, promotions));
    setGlobalApplies(globalAppliesValueOf(existing));
    setGlobalAppliesPicked(false);
    setPublished(existing.storePublished ? "yes" : "no");
    setPublishedPicked(false);
    setLoadedBarcode(existing.barcode);
  }, [existing, barcode, loadedBarcode, promotions]);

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
    setSubmittedCode(event.currentTarget.value.trim());
    event.currentTarget.select();
  }

  /**
   * Opens the product loaded under `code` as if it had been scanned: the
   * way out of a save refused because the scale article already exists
   * under another of its codes.
   */
  function loadBarcode(code: string) {
    upsert.reset();
    setBarcode(code);
    setSubmittedCode(code.trim());
    clearFields();
    barcodeRef.current?.focus();
  }

  const scaleKey = isScaleAmountKey(barcode.trim(), scaleTemplates);
  const saveFailure = posErrorOf(upsert.error);
  const priceCents = priceToSave(price, scaleKey);
  // An article priced by its scale label has no price the store could charge.
  const publishable = !scaleKey && priceCents !== 0;
  const costInput = parseCost(cost);
  const netContent = parseContent(content);
  const stockInput = parseStock(stock);
  /** For an existing product the field is a receive delta, so 0 says nothing. */
  const stockInvalid =
    stockInput === "invalid" || (existing !== undefined && stockInput === 0);
  const canSave =
    barcode.trim() !== "" &&
    // The lookup has answered, and an existing product's values are in the
    // form: before that a save could clear what wasn't loaded yet (cost,
    // content, promotion) or take a scale code's price away without saying so.
    (existing === null ||
      (existing !== undefined && loadedBarcode === barcode.trim())) &&
    name.trim() !== "" &&
    priceCents !== undefined &&
    costInput !== "invalid" &&
    netContent !== "invalid" &&
    !stockInvalid;

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    // canSave already rules out an invalid cost or content (TS narrows
    // through it).
    if (!canSave || upsert.isPending) return;
    setImageError(undefined);
    upsert.mutate({
      args: {
        barcode: barcode.trim(),
        name: name.trim(),
        unitPriceCents: priceCents!,
        ivaRateId: Number(ivaRateId),
        // An emptied field clears the stored cost.
        costPriceCents: costInput ?? null,
        netContent,
        promotionId: promotionArgOf(promotionId),
        ...(globalAppliesPicked
          ? { globalDiscountApplies: globalApplies === "yes" }
          : {}),
        // Only the published flag: the description is the editor's.
        ...(storeCatalog !== undefined && publishedPicked
          ? { storeListing: { published: publishable && published === "yes" } }
          : {}),
        // Only a new product takes its opening count from this form; edits
        // never set totals here (corrections go through the row's pencil).
        stockQuantity:
          existing || typeof stockInput !== "number" ? undefined : stockInput,
      },
      image: storeCatalog !== undefined ? imageFile : undefined,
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
          Facturas A y B. El costo es opcional: es lo que le pagás al
          proveedor por unidad, también con IVA incluido. Si lo cargás, se
          muestra la ganancia por unidad, con el margen (la ganancia sobre el
          precio de venta) y el recargo (la ganancia sobre el costo), sin
          contar promociones ni descuentos; el catálogo muestra el margen
          debajo del precio. Cada venta guarda el costo de ese momento, y{" "}
          <Link to="/reports" className="underline underline-offset-2">
            Informes
          </Link>{" "}
          saca de ahí la ganancia del período. Un artículo de la balanza (cabecera + PLU, como{" "}
          <span className="font-mono">200209</span>) no lleva precio cuando
          la etiqueta de la balanza trae el importe: el campo queda bloqueado
          y se cobra solo escaneando esa etiqueta. Si alguna plantilla de la
          balanza imprime solo el peso, el campo pide el precio por kilo. El
          contenido es
          opcional: si lo cargás (&ldquo;500
          g&rdquo;, &ldquo;1,5 kg&rdquo;, &ldquo;900 ml&rdquo;, &ldquo;2,25
          L&rdquo;, &ldquo;12 u&rdquo;), el catálogo y las etiquetas de
          góndola muestran el contenido y el precio por kilo, por litro o por
          unidad. Si el nombre ya lo dice (&ldquo;Yerba mate 1kg&rdquo;,
          &ldquo;Aceite 900 ml&rdquo;, &ldquo;Cerveza 6x473ml&rdquo;,
          &ldquo;Huevos x12&rdquo;), el campo se completa solo mientras no lo
          escribas a mano. Los descuentos se cargan en{" "}
          <Link to="/promotions" className="underline underline-offset-2">
            Promociones
          </Link>
          , donde los productos se suman a cada promo escaneándolos; acá solo
          se elige entre las promos que ya existen, y un producto lleva una
          sola. &ldquo;Aplica desc. global&rdquo; en &ldquo;No&rdquo; deja al
          producto siempre afuera del descuento de todo el ticket (por
          ejemplo, por pago en efectivo), tenga promo o no: sirve para los de
          margen chico. El stock es opcional: dejá el
          campo vacío para no controlarlo. En un producto nuevo el campo es el
          stock inicial; en uno existente es &ldquo;recibir stock&rdquo; y suma
          unidades al total (negativo para restar por rotura o vencimiento).
          Cada factura aprobada descuenta lo vendido; para corregir el total
          tras un recuento usá el lápiz de la fila.
          {storeCatalog !== undefined && (
            <>
              {" "}
              Para la tienda online, &ldquo;Publicado en la tienda&rdquo; la
              muestra a los compradores
              {storeCatalog === "all"
                ? " (hoy la tienda muestra todo el catálogo con precio, así que no cambia nada)"
                : ""}{" "}
              y la imagen se sube al guardar; la descripción se escribe con
              el lápiz de la fila.
            </>
          )}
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
                    setSubmittedCode("");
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
                  placeholder={scaleKey ? SCALE_PRICE_PLACEHOLDER : "8450,00"}
                  // The labels bring the amount, so there is none to type.
                  disabled={scaleKey}
                  value={scaleKey ? "" : price}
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
            {ready && lookup.isError && (
              <QueryError
                message="No se pudo consultar el código de barras."
                onRetry={() => void lookup.refetch()}
              />
            )}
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
                {scaleKey && !sellsByScaleLabel(existing) && (
                  <p className="text-sm text-amber-700 dark:text-amber-400">
                    Tiene precio {formatCents(existing.unitPriceCents)}, pero la
                    etiqueta de la balanza trae el importe: al guardar queda sin
                    precio y se cobra solo escaneando esa etiqueta.
                  </p>
                )}
                <StockMovements productId={existing._id} />
              </>
            )}
            {/* With a store its two fields wrap to a second line. */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:items-end">
              <Field>
                <FieldLabel htmlFor="cost">Costo (ARS)</FieldLabel>
                <Input
                  id="cost"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="6000,00"
                  value={cost}
                  onChange={(event) => setCost(event.target.value)}
                  aria-invalid={costInput === "invalid"}
                />
              </Field>
              <Field>
                <FieldLabel>Promoción</FieldLabel>
                <PromotionSelect
                  value={promotionId}
                  onChange={setPromotionId}
                  promotions={promotions}
                  ariaLabel="Promoción del producto"
                />
              </Field>
              <Field>
                <FieldLabel>Aplica desc. global</FieldLabel>
                <GlobalDiscountSelect
                  value={globalApplies}
                  onChange={(value) => {
                    setGlobalApplies(value);
                    setGlobalAppliesPicked(true);
                  }}
                  ariaLabel="Aplica el descuento global del ticket al producto"
                />
              </Field>
              {storeCatalog !== undefined && (
                <>
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-published`}>
                      Publicado en la tienda
                    </FieldLabel>
                    <PublishedSelect
                      id={`${fieldId}-published`}
                      value={publishable ? published : "no"}
                      disabled={!publishable}
                      onChange={(value) => {
                        setPublished(value);
                        setPublishedPicked(true);
                      }}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-image`}>Imagen</FieldLabel>
                    <ProductImagePicker
                      id={`${fieldId}-image`}
                      file={imageFile}
                      currentUrl={existing?.image?.url}
                      disabled={upsert.isPending}
                      onChange={setImageFile}
                    />
                  </Field>
                </>
              )}
            </div>
            <MarginNote unitPriceCents={priceCents} costPriceCents={costInput} />
            {imageError && (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                El producto se guardó, pero la imagen no se subió: {imageError}
              </p>
            )}
            {upsert.isError && (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <p className="text-destructive">{errorMessage(upsert.error)}</p>
                {saveFailure?._tag === "ScaleTwinError" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => loadBarcode(saveFailure.twinBarcode)}
                  >
                    Editar {saveFailure.twinBarcode}
                  </Button>
                )}
              </div>
            )}
            {receive.isError && (
              <p className="text-sm text-destructive">
                {errorMessage(receive.error)}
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
function useProductList() {
  const [filter, setFilter] = useState("");
  const term = useDebounced(filter.trim(), 250);
  const searching = term !== "";
  const page = usePaginatedQuery(
    api.products.listProducts,
    searching ? "skip" : {},
    { initialNumItems: PAGE_SIZE },
  );
  const search = useQuery(
    convexQuery(api.products.searchProducts, searching ? { term } : "skip"),
  );
  return { filter, setFilter, term, searching, page, search };
}

function ProductList({
  list,
  promotions,
  scaleTemplates,
  storeCatalog,
}: {
  list: ReturnType<typeof useProductList>;
  promotions: Promotion[];
  scaleTemplates: ScaleTemplate[];
  storeCatalog: StoreCatalog;
}) {
  const { filter, setFilter, term, searching, page, search } = list;
  const remove = useMutation({
    mutationFn: useConvexMutation(api.products.removeProduct),
  });
  const seed = useMutation({
    mutationFn: useConvexMutation(api.products.seedDemoProducts),
  });
  const editor = useProductEditor(promotions, scaleTemplates, storeCatalog);

  // Undefined while the first page or a new search term is in flight. The
  // card (and the search input, with its focus) stays mounted meanwhile.
  const visible = searching ? search.data : page.results;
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
          <QueryPending queries={[search]} message="No se pudo buscar el producto." />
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
                {errorMessage(seed.error)}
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
                <TableHead className="text-right whitespace-normal">
                  Desc. global
                </TableHead>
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
                  storeCatalog={storeCatalog}
                  editing={editor.editingId === product._id}
                  onEdit={() => editor.edit(product)}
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
            {errorMessage(remove.error)}
          </p>
        )}
        {editor.panel}
      </CardContent>
    </Card>
  );
}

/** One catalog line; its pencil opens the product in the editor panel. */
function ProductRow({
  product,
  promotions,
  storeCatalog,
  editing,
  onEdit,
  onDelete,
  deleting,
}: {
  product: Doc<"products">;
  promotions: Promotion[];
  storeCatalog: StoreCatalog;
  /** Whether the editor panel has this product open, to mark its row. */
  editing: boolean;
  onEdit: () => void;
  onDelete: () => void;
  deleting: boolean;
}) {
  // What the register would sell it with: its promotion (unless the rule
  // is not a discount at this price) or a legacy own discount. An article
  // without a price sells through its scale labels, which keep a
  // percentage only (with the promotion goes its whole-ticket opt-out,
  // as in scannedLine).
  const resolved = applyPromotions(product, promotions);
  const applied =
    sellsByScaleLabel(product) && !keptOnScaleLabel(resolved.discount)
      ? {
          ...resolved,
          discount: undefined,
          promotionId: undefined,
          promotionGlobalDiscountApplies: undefined,
        }
      : resolved;
  const promotion = promotions.find(
    (candidate) => candidate.id === product.promotionId,
  );
  return (
    <TableRow data-state={editing ? "selected" : undefined}>
      <TableCell className="font-mono">{product.barcode}</TableCell>
      {/* The name and the promotion wrap, so however long they are the
          table fits the card; wrap-anywhere lets a long unbroken word
          break too. Below 8rem the name would break mid-word, so a
          narrower screen scrolls the table instead. */}
      <TableCell className="min-w-32 font-medium whitespace-normal wrap-anywhere">
        {storeCatalog !== undefined && product.image ? (
          <div className="flex items-center gap-2">
            <img
              src={product.image.url}
              alt=""
              loading="lazy"
              className="size-8 shrink-0 rounded object-cover"
            />
            <span>{product.name}</span>
          </div>
        ) : (
          product.name
        )}
        {/* When the store lists the whole catalog, every priced product is
            in it, so the marker would only be noise. */}
        {storeCatalog === "published" && product.storePublished && (
          <Badge variant="outline" className="mt-1">
            En la tienda
          </Badge>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {catalogPriceText(product)}
        <MarginLine product={product} />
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
        {product.storeReserved !== undefined && (
          <span className="block text-xs text-muted-foreground">
            {product.storeReserved} en reserva
          </span>
        )}
      </TableCell>
      <TableCell className="text-right whitespace-normal wrap-anywhere">
        {applied.discount ? (
          <>
            <Badge variant="secondary">
              {discountLabel(applied.discount)}
            </Badge>
            <span className="block text-xs text-muted-foreground">
              {applied.promotionId !== undefined && promotion
                ? promotion.name
                : "descuento anterior, sin convertir"}
            </span>
          </>
        ) : promotion ? (
          <>
            <span className="text-sm">{promotion.name}</span>
            <span className="block text-xs text-destructive">
              no aplica a este precio
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
        {applied.promotionGlobalDiscountApplies === false && (
          <span className="block text-xs text-muted-foreground">
            sin desc. global en la promo
          </span>
        )}
      </TableCell>
      <TableCell className="text-right">
        {product.globalDiscountApplies === false ? (
          <Badge variant="outline">No</Badge>
        ) : (
          <span className="text-muted-foreground">Sí</span>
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
            onClick={onEdit}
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

/**
 * The catalog's product editor. It lives in a panel at the side rather than
 * in the row: under their columns its inputs and selects were far wider
 * than the card. The panel leaves the list usable, to scroll and search it
 * or compare with other products while one is edited. A pencil moves it to
 * its product, and leaving it with unsaved changes (for another product,
 * Escape, Cancelar) asks first. Returns the product open in it, the
 * pencils' handler and the panel to render.
 */
function useProductEditor(
  promotions: Promotion[],
  scaleTemplates: ScaleTemplate[],
  storeCatalog: StoreCatalog,
) {
  const [open, setOpen] = useState(false);
  /** Kept once closed, so the panel slides out with its product still in it. */
  const [draft, setDraft] = useState<EditorDraft>();
  /** A move waiting for the operator to drop the changes: to `to`, or closing. */
  const [leaving, setLeaving] = useState<{
    to: Doc<"products"> | undefined;
  }>();

  const upsert = useMutation({
    mutationFn: useConvexMutation(api.products.upsertProduct),
    onSuccess: () => setOpen(false),
  });

  // The product as stored now, which a sale may have moved. Once it is
  // deleted (its trash, another device) the panel closes: saving would
  // create it again.
  const { data: stored } = useQuery(
    convexQuery(
      api.products.productByBarcode,
      open && draft ? { barcode: draft.product.barcode } : "skip",
    ),
  );
  useEffect(() => {
    if (stored !== null) return;
    setOpen(false);
    setLeaving(undefined);
  }, [stored]);

  const dirty =
    open &&
    draft !== undefined &&
    (Object.keys(draft.opened) as (keyof EditorValues)[]).some(
      (field) => draft.values[field] !== draft.opened[field],
    );

  /** Opens the panel on `product`, or closes it. */
  function show(product: Doc<"products"> | undefined) {
    upsert.reset();
    setLeaving(undefined);
    if (product === undefined) {
      setOpen(false);
      return;
    }
    const values = editorValuesOf(product, promotions);
    setDraft({ product, opened: values, values, stockEdited: false });
    setOpen(true);
  }

  /** Moves the panel to `to` (closes it when undefined), asking first when changes would be lost. */
  function leaveFor(to: Doc<"products"> | undefined) {
    if (upsert.isPending) return;
    if (dirty) {
      setLeaving({ to });
      return;
    }
    show(to);
  }

  const panel = (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) leaveFor(undefined);
        }}
        // The list stays usable beside it, and a click on it keeps the panel.
        modal={false}
        disablePointerDismissal
      >
        {/* Docked: the page moves aside for it where it fits (see __root). */}
        <SheetContent showOverlay={false} data-docked="">
          {draft && (
            <ProductEditor
              draft={draft}
              onChange={(update) =>
                setDraft((current) => current && update(current))
              }
              product={stored ?? draft.product}
              promotions={promotions}
              scaleTemplates={scaleTemplates}
              storeCatalog={storeCatalog}
              saving={upsert.isPending}
              error={
                upsert.isError ? errorMessage(upsert.error) : undefined
              }
              onSave={(args) => upsert.mutate(args)}
              onCancel={() => leaveFor(undefined)}
            />
          )}
        </SheetContent>
      </Sheet>
      {/* Beside the panel: nested in it, Base UI drops the question's backdrop. */}
      <DiscardChangesDialog
        open={leaving !== undefined}
        onOpenChange={(next) => {
          if (!next) setLeaving(undefined);
        }}
        itemName={draft?.product.name ?? ""}
        onDiscard={() => show(leaving?.to)}
      />
    </>
  );

  return {
    editingId: open ? draft?.product._id : undefined,
    edit(product: Doc<"products">) {
      // Its own pencil again: the panel already shows it.
      if (open && product._id === draft?.product._id) return;
      leaveFor(product);
    },
    panel,
  };
}

/** The editor panel's header, fields and buttons for the product in `draft`. */
function ProductEditor({
  draft,
  onChange,
  product,
  promotions,
  scaleTemplates,
  storeCatalog,
  saving,
  error,
  onSave,
  onCancel,
}: {
  draft: EditorDraft;
  /** Applies an edit to the draft as it is by then. */
  onChange: (update: (draft: EditorDraft) => EditorDraft) => void;
  /** The product as stored now. */
  product: Doc<"products">;
  promotions: Promotion[];
  scaleTemplates: ScaleTemplate[];
  storeCatalog: StoreCatalog;
  saving: boolean;
  error: string | undefined;
  onSave: (args: FunctionArgs<typeof api.products.upsertProduct>) => void;
  onCancel: () => void;
}) {
  const fieldId = useId();
  const { values } = draft;
  function setValue(field: keyof EditorValues, value: string) {
    onChange((current) => ({
      ...current,
      values: { ...current.values, [field]: value },
    }));
  }

  // The scale labels bring the amount, so the price stays locked empty.
  const scaleKey = isScaleAmountKey(product.barcode, scaleTemplates);
  const priceCents = priceToSave(values.price, scaleKey);
  const costInput = parseCost(values.cost);
  const netContent = parseContent(values.content);
  const stockInput = parseStock(values.stock);
  // An article priced by its scale label has no price the store could charge.
  const publishable = !scaleKey && priceCents !== 0;
  const canSave =
    values.name.trim() !== "" &&
    priceCents !== undefined &&
    costInput !== "invalid" &&
    netContent !== "invalid" &&
    stockInput !== "invalid" &&
    values.description.length <= PRODUCT_DESCRIPTION_MAX_LENGTH;

  return (
    <>
      <SheetHeader>
        <SheetTitle>Editar producto</SheetTitle>
        <SheetDescription>
          Código <span className="font-mono">{product.barcode}</span>
        </SheetDescription>
      </SheetHeader>
      <div className="flex-1 overflow-y-auto px-4 pb-1">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-name`}>Nombre</FieldLabel>
            <Input
              id={`${fieldId}-name`}
              value={values.name}
              onChange={(event) => {
                const next = event.target.value;
                followName(values.name, next, values.content, (content) =>
                  setValue("content", content),
                );
                setValue("name", next);
              }}
            />
          </Field>
          <div className="grid grid-cols-2 items-start gap-4">
            <Field className="min-w-0">
              <FieldLabel htmlFor={`${fieldId}-price`}>Precio (ARS)</FieldLabel>
              <Input
                id={`${fieldId}-price`}
                className="text-right"
                inputMode="decimal"
                placeholder={scaleKey ? SCALE_PRICE_PLACEHOLDER : undefined}
                disabled={scaleKey}
                value={scaleKey ? "" : values.price}
                onChange={(event) => setValue("price", event.target.value)}
                aria-invalid={priceCents === undefined}
              />
            </Field>
            <Field className="min-w-0">
              <FieldLabel htmlFor={`${fieldId}-cost`}>Costo (ARS)</FieldLabel>
              <Input
                id={`${fieldId}-cost`}
                className="text-right"
                inputMode="decimal"
                placeholder="—"
                value={values.cost}
                onChange={(event) => setValue("cost", event.target.value)}
                aria-invalid={costInput === "invalid"}
              />
            </Field>
          </div>
          <MarginNote unitPriceCents={priceCents} costPriceCents={costInput} />
          {scaleKey && !sellsByScaleLabel(product) && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Tiene precio {formatCents(product.unitPriceCents)}, pero la
              etiqueta de la balanza trae el importe: al guardar queda sin
              precio y se cobra solo escaneando esa etiqueta.
            </p>
          )}
          <div className="grid grid-cols-2 items-start gap-4">
            <Field className="min-w-0">
              <FieldLabel htmlFor={`${fieldId}-content`}>Contenido</FieldLabel>
              <Input
                id={`${fieldId}-content`}
                className="text-right"
                placeholder="—"
                value={values.content}
                onChange={(event) => setValue("content", event.target.value)}
                aria-invalid={netContent === "invalid"}
              />
            </Field>
            <Field className="min-w-0">
              <FieldLabel htmlFor={`${fieldId}-stock`}>Stock</FieldLabel>
              <Input
                id={`${fieldId}-stock`}
                className="text-right"
                inputMode="numeric"
                placeholder="—"
                value={values.stock}
                onChange={(event) => {
                  const stock = event.target.value;
                  onChange((current) => ({
                    ...current,
                    values: { ...current.values, stock },
                    stockEdited: true,
                  }));
                }}
                aria-invalid={stockInput === "invalid"}
              />
              <FieldDescription>
                El total tras un recuento; vacío, no se controla.
              </FieldDescription>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-iva`}>IVA</FieldLabel>
            <IvaSelect
              id={`${fieldId}-iva`}
              value={values.ivaRateId}
              onChange={(ivaRateId) => setValue("ivaRateId", ivaRateId)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-promotion`}>Promoción</FieldLabel>
            <PromotionSelect
              id={`${fieldId}-promotion`}
              value={values.promotionId}
              onChange={(promotionId) => setValue("promotionId", promotionId)}
              promotions={promotions}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-global`}>
              Aplica desc. global
            </FieldLabel>
            <GlobalDiscountSelect
              id={`${fieldId}-global`}
              value={values.globalApplies}
              onChange={(globalApplies) =>
                setValue("globalApplies", globalApplies)
              }
            />
          </Field>
          {storeCatalog !== undefined && (
            <>
              <Separator />
              <p className="text-sm font-medium">Tienda online</p>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-published`}>
                  Publicado en la tienda
                </FieldLabel>
                <PublishedSelect
                  id={`${fieldId}-published`}
                  value={publishable ? values.published : "no"}
                  disabled={!publishable}
                  onChange={(published) => setValue("published", published)}
                />
                <FieldDescription>
                  {publishable
                    ? "Cuenta cuando la tienda muestra solo los productos publicados."
                    : "Se cobra con la etiqueta de la balanza: no se vende online."}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-description`}>Descripción</FieldLabel>
                <Textarea
                  id={`${fieldId}-description`}
                  value={values.description}
                  maxLength={PRODUCT_DESCRIPTION_MAX_LENGTH}
                  placeholder="Lo que el comprador ve debajo del nombre."
                  onChange={(event) => setValue("description", event.target.value)}
                />
              </Field>
              <ProductImageField product={product} />
            </>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </FieldGroup>
      </div>
      <SheetFooter>
        <Button
          disabled={!canSave || saving}
          onClick={() => {
            if (
              stockInput === "invalid" ||
              netContent === "invalid" ||
              costInput === "invalid"
            ) {
              return;
            }
            onSave({
              barcode: product.barcode,
              // Refused once the product is deleted, instead of recreating it.
              productId: draft.product._id,
              name: values.name.trim(),
              unitPriceCents: priceCents!,
              ivaRateId: Number(values.ivaRateId),
              // An emptied field clears the stored cost.
              costPriceCents: costInput ?? null,
              netContent,
              promotionId: promotionArgOf(values.promotionId),
              globalDiscountApplies: values.globalApplies === "yes",
              ...(storeCatalog !== undefined
                ? {
                    storeListing: {
                      published: publishable && values.published === "yes",
                      description: values.description,
                    },
                  }
                : {}),
              // Edited → correct to the counted total (empty stops
              // tracking); untouched → leave the stock alone.
              stockQuantity: !draft.stockEdited
                ? undefined
                : typeof stockInput === "number"
                  ? stockInput
                  : null,
            });
          }}
        >
          {saving ? "Guardando…" : "Guardar"}
        </Button>
        <Button variant="outline" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
      </SheetFooter>
    </>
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
      setImportError(errorMessage(error));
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
          este catálogo actualiza nombre, precio e IVA y conserva su
          promoción y su stock; el resto se crea. Se puede repetir sin
          duplicar.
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

/** Products per migrateLegacyWeights call. */
const WEIGHT_MIGRATION_PAGE_SIZE = 500;

/**
 * The conversion of the weight the previous version stored in grams into
 * the current net content. A product moves over by itself when it is
 * saved; this does it for the whole catalog at once.
 */
function LegacyWeightCard() {
  const migratePage = useConvexMutation(api.products.migrateLegacyWeights);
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
          paginationOpts: { numItems: WEIGHT_MIGRATION_PAGE_SIZE, cursor },
        });
        converted += page.converted;
        cursor = page.isDone ? null : page.continueCursor;
      } while (cursor !== null);
      return converted;
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pesos de la versión anterior</CardTitle>
        <CardDescription>
          La versión anterior guardaba el peso de cada producto en gramos;
          ahora el contenido lleva su unidad (g, ml o unidades). Un producto
          pasa al esquema actual cuando se guarda; la conversión lo hace con
          todo el catálogo de una vez, sin cambiar lo que muestran el
          catálogo ni las etiquetas, y se puede repetir sin efecto.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={migrate.isPending}
          onClick={() => migrate.mutate()}
        >
          {migrate.isPending ? "Convirtiendo…" : "Convertir los pesos"}
        </Button>
        {migrate.isSuccess && (
          <p className="text-sm text-muted-foreground">
            {migrate.data === 0
              ? "No había nada que convertir."
              : `Se convirtió el peso de ${migrate.data} productos.`}
          </p>
        )}
        {migrate.isError && (
          <p className="text-sm text-destructive">
            {errorMessage(migrate.error)}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
