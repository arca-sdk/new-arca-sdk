import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated, usePaginatedQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { Pencil, ScanBarcode, Trash2, X } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  catalogPriceText,
  keptOnScaleLabel,
  sellsByScaleLabel,
} from "#/lib/barcodes.ts";
import { GlobalDiscountSelect } from "#/components/global-discount-select.tsx";
import { errorMessage } from "#/lib/errors";
import { COUNTED_PRODUCTS_LIMIT } from "#/lib/promotions.ts";
import { useDebounced } from "#/lib/use-debounced.ts";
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
import {
  discountLabel,
  isValidDiscountPercent,
  isValidNForM,
  isValidPack,
  isValidProductDiscount,
  PROMOTION_NAME_MAX_LENGTH,
  type ProductDiscount,
  type Promotion,
} from "@arca-sdk/core/invoice";
import { centsToPriceInput, parsePriceToCents } from "@arca-sdk/core/format";

export const Route = createFileRoute("/_authed/_admin/promotions")({
  component: PromotionsPage,
});

/* -------------------------------------------------------------------------
 * The rule editor: kind, value and the whole-ticket opt-out.
 * ------------------------------------------------------------------------- */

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

/**
 * The editor's rule → the mutation payload, or "invalid" (keeps the save
 * button disabled: bad percent, bad price, a malformed NxM promo, or a
 * pack that is not two or more units for a whole number of cents). A
 * promotion prices many products, so only the shape is checked here; the
 * server checks a sale price or a pack against each member's list price
 * and reports the product.
 */
function parseDiscount(kind: DiscountKind, value: string): ProductDiscount | "invalid" {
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
      if (!isValidPack(units, packPriceCents, Number.POSITIVE_INFINITY)) {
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
      if (cents === undefined || cents <= 0) return "invalid";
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

function discountValueOf(discount: ProductDiscount): string {
  switch (discount.kind) {
    case "percent":
      return String(discount.percent);
    case "price":
      return centsToPriceInput(discount.salePriceCents);
    case "nForM":
      return `${discount.buy}x${discount.pay}`;
    case "pack":
      return `${discount.units}x${centsToPriceInput(discount.packPriceCents)}`;
  }
}

/* -------------------------------------------------------------------------
 * The page.
 * ------------------------------------------------------------------------- */

function PromotionsPage() {
  return (
    /* The queries and mutations need the Clerk identity on the Convex socket. */
    <Authenticated>
      <Promotions />
    </Authenticated>
  );
}

const EMPTY_PROMOTIONS: Promotion[] = [];

/**
 * Promotions are the only place a discount lives, and a product belongs to
 * at most one, so the page is: the rule editor, the list, and — for the
 * promotion picked in the list or just created — its products, added by
 * scanning them. Creating a promotion selects it so the scanner can go
 * straight to work.
 */
function Promotions() {
  const { data } = useQuery(convexQuery(api.promotions.listPromotions, {}));
  const promotions = data ?? EMPTY_PROMOTIONS;
  const { data: unmigrated } = useQuery(
    convexQuery(api.promotions.hasUnmigratedPromotions, {}),
  );
  const [selectedId, setSelectedId] = useState<Id<"promotions"> | undefined>();
  const [editingId, setEditingId] = useState<Id<"promotions"> | undefined>();
  const selected = promotions.find((promotion) => promotion.id === selectedId);
  const editing = promotions.find((promotion) => promotion.id === editingId);

  // A promotion deleted (here or from another tab) drops out of the
  // selection and the editor once the list confirms it is gone.
  useEffect(() => {
    if (data === undefined) return;
    if (selectedId !== undefined && !selected) setSelectedId(undefined);
    if (editingId !== undefined && !editing) setEditingId(undefined);
  }, [data, selectedId, selected, editingId, editing]);

  return (
    <div className="flex flex-col gap-6">
      {unmigrated && <LegacyDataCard pending />}
      {/* Keyed so picking a promotion to edit starts the form from it. */}
      <PromotionEditor
        key={editingId ?? "new"}
        editing={editing}
        onDone={() => setEditingId(undefined)}
        onCreated={setSelectedId}
      />
      <PromotionList
        promotions={promotions}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onEdit={(id) => {
          setEditingId(id);
          setSelectedId(id);
        }}
      />
      {selected && (
        <PromotionProductsCard key={selected.id} promotion={selected} />
      )}
      {!unmigrated && <LegacyDataCard pending={false} />}
    </div>
  );
}

/**
 * Creates a promotion or, after the pencil in the list, edits `editing`
 * (mounted fresh for each one, so the fields start from it).
 */
function PromotionEditor({
  editing,
  onDone,
  onCreated,
}: {
  editing: Promotion | undefined;
  /** An edit was saved or cancelled: back to the empty form. */
  onDone: () => void;
  onCreated: (id: Id<"promotions">) => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [discountKind, setDiscountKind] = useState<DiscountKind>(
    editing?.discount.kind ?? "nForM",
  );
  const [discountValue, setDiscountValue] = useState(
    editing ? discountValueOf(editing.discount) : "",
  );
  const [globalApplies, setGlobalApplies] = useState(
    editing?.globalDiscountApplies === false ? "no" : "yes",
  );
  const editingId = editing?.id as Id<"promotions"> | undefined;

  function reset() {
    setName("");
    setDiscountKind("nForM");
    setDiscountValue("");
    setGlobalApplies("yes");
  }

  const upsertPromotion = useConvexMutation(api.promotions.upsertPromotion);
  const upsert = useMutation({
    // Typed by hand so onSuccess can tell a create from an update.
    mutationFn: (args: FunctionArgs<typeof api.promotions.upsertPromotion>) =>
      upsertPromotion(args),
    onSuccess: (id, variables) => {
      if (variables.id === undefined) {
        reset();
        onCreated(id as Id<"promotions">);
      } else {
        onDone();
      }
    },
  });

  const discount = parseDiscount(discountKind, discountValue);
  const canSave =
    name.trim() !== "" &&
    name.trim().length <= PROMOTION_NAME_MAX_LENGTH &&
    discount !== "invalid";

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    // canSave already rules out an invalid rule (TS narrows through it).
    if (!canSave || upsert.isPending) return;
    upsert.mutate({
      ...(editingId ? { id: editingId } : {}),
      name: name.trim(),
      discount,
      globalDiscountApplies: globalApplies === "no" ? false : undefined,
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{editing ? "Editar promoción" : "Nueva promoción"}</CardTitle>
        <CardDescription>
          Acá se cargan todos los descuentos. Una promoción es una regla
          —porcentaje, precio de oferta, NxM o precio por cantidad— y los
          productos que la llevan: al crearla, escaneá los productos para
          sumarlos. &ldquo;2 x $4.500&rdquo; con los cuatro sabores de una
          galletita deja al cliente combinar cualquiera de ellos. Un producto
          lleva una sola promoción, así siempre se sabe cuál se cobra; un
          precio de oferta o un pack que no quede por debajo del precio de
          lista de un producto se rechaza al sumarlo. &ldquo;Aplica desc.
          global&rdquo; decide si el descuento de todo el ticket (por ejemplo,
          por pago en efectivo) se suma a la promoción; con &ldquo;No&rdquo;,
          las unidades que la promo no alcanza (una sola de un &ldquo;2 x
          $18.000&rdquo;, la tercera de un 2x1) lo reciben igual. En{" "}
          <Link to="/catalog" className="underline underline-offset-2">
            Catálogo
          </Link>{" "}
          cada producto muestra su promoción y permite cambiarla por otra
          existente, y ahí se marca un producto que no recibe nunca el
          descuento global, aunque su promo diga &ldquo;Sí&rdquo;; la lista
          de productos de cada promo lo señala.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            {editing && (
              <p className="text-sm text-muted-foreground">
                Editando <span className="font-medium">{editing.name}</span>.
              </p>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] sm:items-end">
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
                  {upsert.isPending
                    ? "Guardando…"
                    : editing
                      ? "Guardar"
                      : "Crear promoción"}
                </Button>
                {editing && (
                  <Button type="button" variant="outline" onClick={onDone}>
                    Cancelar
                  </Button>
                )}
              </div>
            </div>
            {upsert.isError && (
              <p className="text-sm text-destructive">
                {errorMessage(upsert.error)}
              </p>
            )}
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

/** "12" or "1000+" for the list. */
function countLabel(count: number | undefined): string {
  if (count === undefined) return "…";
  return count > COUNTED_PRODUCTS_LIMIT ? `${COUNTED_PRODUCTS_LIMIT}+` : String(count);
}

/** Every promotion by name, with how many products each one covers. */
function PromotionList({
  promotions,
  selectedId,
  onSelect,
  onEdit,
}: {
  promotions: Promotion[];
  selectedId: Id<"promotions"> | undefined;
  onSelect: (id: Id<"promotions">) => void;
  onEdit: (id: Id<"promotions">) => void;
}) {
  const { data: counts } = useQuery(
    convexQuery(api.promotions.promotionProductCounts, {}),
  );
  const countOf = (id: string) =>
    counts === undefined ? undefined : (counts.find((c) => c.id === id)?.count ?? 0);

  const removeBatch = useConvexMutation(api.promotions.removePromotion);
  const remove = useMutation({
    // A promotion with many products is detached a batch per call.
    mutationFn: async (id: Id<"promotions">) => {
      let done = false;
      while (!done) ({ done } = await removeBatch({ id }));
    },
  });

  /**
   * The promotion whose removal is being confirmed; kept after the answer
   * so the dialog does not go blank while it fades out.
   */
  const [removal, setRemoval] = useState<
    { promotion: Promotion; open: boolean } | undefined
  >();
  /**
   * The confirmation opens on itself, not on a button: this page is
   * scanned into, and a scanner's Enter on Eliminar (the browser's own
   * confirm starts there) would remove the promotion unasked, or on
   * Cancelar would answer for the cashier.
   */
  const confirmRef = useRef<HTMLDivElement>(null);
  const removing = removal?.promotion;
  const removingCount = removing && countOf(removing.id);

  function closeRemoval() {
    setRemoval((current) => current && { ...current, open: false });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Promociones</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {promotions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay promociones.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead className="text-right">Descuento</TableHead>
                <TableHead className="text-right">Productos</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {promotions.map((promotion) => {
                const id = promotion.id as Id<"promotions">;
                return (
                  <TableRow
                    key={promotion.id}
                    data-state={id === selectedId ? "selected" : undefined}
                  >
                    <TableCell className="font-medium">{promotion.name}</TableCell>
                    <TableCell className="text-right">
                      <Badge variant="secondary">
                        {discountLabel(promotion.discount)}
                      </Badge>
                      {promotion.globalDiscountApplies === false && (
                        <span className="block text-xs text-muted-foreground">
                          sin desc. global en la promo
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {countLabel(countOf(promotion.id))}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant={id === selectedId ? "secondary" : "outline"}
                          size="sm"
                          aria-label={`Productos de ${promotion.name}`}
                          onClick={() => onSelect(id)}
                        >
                          <ScanBarcode />
                          Productos
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Editar ${promotion.name}`}
                          onClick={() => onEdit(id)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Eliminar ${promotion.name}`}
                          disabled={remove.isPending}
                          onClick={() => setRemoval({ promotion, open: true })}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {remove.isError && (
          <p className="text-sm text-destructive">
            {errorMessage(remove.error)}
          </p>
        )}
        <AlertDialog
          open={removal?.open ?? false}
          onOpenChange={(open) => {
            if (!open) closeRemoval();
          }}
        >
          <AlertDialogContent ref={confirmRef} initialFocus={confirmRef}>
            <AlertDialogHeader>
              <AlertDialogTitle>
                ¿Eliminar la promo «{removing?.name}»?
              </AlertDialogTitle>
              {removingCount !== undefined && removingCount > 0 && (
                <AlertDialogDescription>
                  Sus {countLabel(removingCount)} productos vuelven a precio de
                  lista.
                </AlertDialogDescription>
              )}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (removing) remove.mutate(removing.id as Id<"promotions">);
                  closeRemoval();
                }}
              >
                Eliminar
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}

/** Members per page of the products list. */
const PAGE_SIZE = 50;
/** Most name-search hits offered for adding. */
const SEARCH_LIMIT = 50;

/** What the last add attempt said, shown under the scan field. */
type AddFeedback =
  | { kind: "added" | "already"; name: string }
  | {
      kind: "conflict";
      barcode: string;
      name: string;
      currentPromotion: string;
    }
  | { kind: "error"; message: string };

/**
 * The products of one promotion: a scan field that adds the scanned code
 * (the cursor stays there, so one product after another can be scanned),
 * a name search for a product that is not at hand, and the list of members
 * with the rule checked against each price. A product that belongs to
 * another promotion is not moved silently: the page names it and asks.
 */
function PromotionProductsCard({ promotion }: { promotion: Promotion }) {
  const promotionId = promotion.id as Id<"promotions">;
  const [barcode, setBarcode] = useState("");
  const [feedback, setFeedback] = useState<AddFeedback | undefined>();
  const [filter, setFilter] = useState("");
  const term = useDebounced(filter.trim(), 250);
  const scanRef = useRef<HTMLInputElement>(null);

  const addProduct = useConvexMutation(api.promotions.addProductToPromotion);
  const add = useMutation({
    mutationFn: (args: { barcode: string; move?: boolean }) =>
      addProduct({ promotionId, ...args }),
    onSuccess: (result, args) => {
      if (result.status === "conflict") {
        setFeedback({
          kind: "conflict",
          barcode: args.barcode,
          name: result.product.name,
          currentPromotion: result.currentPromotion.name,
        });
        return;
      }
      setFeedback({ kind: result.status, name: result.product.name });
      // Back to the scanner, cleared, for the next product.
      setBarcode("");
      scanRef.current?.focus();
    },
    onError: (error) => {
      setFeedback({ kind: "error", message: errorMessage(error) });
      // The code stays on screen, selected, so the next scan replaces it.
      scanRef.current?.focus();
      scanRef.current?.select();
    },
  });
  const removeMember = useMutation({
    mutationFn: useConvexMutation(api.promotions.removeProductFromPromotion),
  });

  const members = usePaginatedQuery(
    api.promotions.listPromotionProducts,
    { promotionId },
    { initialNumItems: PAGE_SIZE },
  );
  const { data: hits } = useQuery(
    convexQuery(api.products.searchProducts, term === "" ? "skip" : { term }),
  );

  /**
   * A scanner types the code and sends Enter: that is the add. The field
   * is never disabled (that would drop the focus), so a scan that lands
   * while the previous one is in flight just waits for the next Enter.
   */
  function handleScanKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const code = barcode.trim();
    if (code === "" || add.isPending) return;
    add.mutate({ barcode: code });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Productos de «{promotion.name}»{" "}
          <Badge variant="secondary" className="ml-1 align-middle">
            {discountLabel(promotion.discount)}
          </Badge>
        </CardTitle>
        <CardDescription>
          Escaneá el código de barras de cada producto (o tipealo y Enter)
          para sumarlo a la promo; el cursor se queda en el campo para el
          siguiente. Si no lo tenés a mano, buscalo por nombre. Un producto
          que ya está en otra promo no se mueve sin preguntar. Los marcados
          en Catálogo sin descuento global no lo reciben nunca, aunque la
          promo diga &ldquo;Sí&rdquo;.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="promotion-scan">Escanear producto</FieldLabel>
            <Input
              id="promotion-scan"
              ref={scanRef}
              autoFocus
              inputMode="numeric"
              autoComplete="off"
              placeholder="Escaneá o tipeá el código y Enter"
              value={barcode}
              onChange={(event) => setBarcode(event.target.value)}
              onKeyDown={handleScanKeyDown}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="promotion-search">Buscar por nombre</FieldLabel>
            <Input
              id="promotion-search"
              autoComplete="off"
              placeholder="Galletitas…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </Field>
        </div>
        {feedback && (
          <AddFeedbackLine
            feedback={feedback}
            pending={add.isPending}
            onMove={(code) => add.mutate({ barcode: code, move: true })}
            onDismiss={() => {
              setFeedback(undefined);
              setBarcode("");
              scanRef.current?.focus();
            }}
          />
        )}
        {term !== "" && (
          <SearchHits
            hits={hits}
            term={term}
            promotion={promotion}
            pending={add.isPending}
            onAdd={(code) => add.mutate({ barcode: code })}
          />
        )}
        {members.results.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {members.status === "Exhausted"
              ? "Todavía no tiene productos."
              : "Cargando…"}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Código</TableHead>
                <TableHead>Nombre</TableHead>
                <TableHead className="text-right">Precio</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.results.map((product) => (
                <TableRow key={product._id}>
                  <TableCell className="font-mono">{product.barcode}</TableCell>
                  <TableCell className="font-medium">
                    {product.name}
                    {sellsByScaleLabel(product) &&
                    !keptOnScaleLabel(promotion.discount) ? (
                      <span className="block text-xs text-destructive">
                        la promo no aplica: se cobra con el importe de la
                        etiqueta de la balanza
                      </span>
                    ) : (
                      !isValidProductDiscount(
                        promotion.discount,
                        product.unitPriceCents,
                      ) && (
                        <span className="block text-xs text-destructive">
                          la promo no aplica a este precio: se cobra a precio
                          de lista
                        </span>
                      )
                    )}
                    {product.globalDiscountApplies === false && (
                      <span className="block text-xs text-muted-foreground">
                        sin desc. global (marcado en Catálogo)
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {catalogPriceText(product)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Quitar ${product.name} de la promo`}
                      disabled={removeMember.isPending}
                      onClick={() =>
                        removeMember.mutate({ productId: product._id })
                      }
                    >
                      <X />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {members.status === "CanLoadMore" && (
          <div>
            <Button variant="outline" onClick={() => members.loadMore(PAGE_SIZE)}>
              Cargar más
            </Button>
          </div>
        )}
        {members.status === "LoadingMore" && (
          <p className="text-sm text-muted-foreground">Cargando…</p>
        )}
        {removeMember.isError && (
          <p className="text-sm text-destructive">
            {errorMessage(removeMember.error)}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function AddFeedbackLine({
  feedback,
  pending,
  onMove,
  onDismiss,
}: {
  feedback: AddFeedback;
  pending: boolean;
  onMove: (barcode: string) => void;
  onDismiss: () => void;
}) {
  switch (feedback.kind) {
    case "added":
      return (
        <p className="text-sm">
          Se sumó <span className="font-medium">{feedback.name}</span>.
        </p>
      );
    case "already":
      return (
        <p className="text-sm text-muted-foreground">
          <span className="font-medium">{feedback.name}</span> ya está en esta
          promo.
        </p>
      );
    case "error":
      return <p className="text-sm text-destructive">{feedback.message}</p>;
    case "conflict":
      return (
        <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <span>
            <span className="font-medium">{feedback.name}</span> está en{" "}
            <span className="font-medium">«{feedback.currentPromotion}»</span>.
            ¿Moverlo a esta promo?
          </span>
          <Button
            size="sm"
            disabled={pending}
            onClick={() => onMove(feedback.barcode)}
          >
            Mover
          </Button>
          <Button size="sm" variant="outline" onClick={onDismiss}>
            Dejar donde está
          </Button>
        </div>
      );
  }
}

/** The name-search hits, each with what adding it would do. */
function SearchHits({
  hits,
  term,
  promotion,
  pending,
  onAdd,
}: {
  hits: Doc<"products">[] | undefined;
  term: string;
  promotion: Promotion;
  pending: boolean;
  onAdd: (barcode: string) => void;
}) {
  if (hits === undefined) {
    return <p className="text-sm text-muted-foreground">Buscando…</p>;
  }
  if (hits.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Ningún producto coincide con «{term}».
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      {hits.length >= SEARCH_LIMIT && (
        <p className="text-sm text-muted-foreground">
          Se muestran los primeros {SEARCH_LIMIT} resultados; afiná la
          búsqueda para ver el resto.
        </p>
      )}
      <ul className="flex flex-col divide-y">
        {hits.map((product) => {
          const inThis = product.promotionId === promotion.id;
          return (
            <li
              key={product._id}
              className="flex items-center justify-between gap-3 py-1.5 text-sm"
            >
              <span>
                <span className="font-medium">{product.name}</span>
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  {product.barcode}
                </span>
                <span className="ml-2 tabular-nums text-muted-foreground">
                  {catalogPriceText(product)}
                </span>
              </span>
              {inThis ? (
                <span className="text-xs text-muted-foreground">en esta promo</span>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => onAdd(product.barcode)}
                >
                  {product.promotionId === undefined ? "Sumar" : "Mover acá"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Products per migrateLegacyPromotions call. */
const MIGRATION_PAGE_SIZE = 500;

/**
 * The conversion from the previous schemes (a promotion pointed at a tag
 * or a barcode; before that, the discount lived on the product). Shown at
 * the top, as a warning, while a promotion still carries a legacy target:
 * until it runs, those products sell at list price.
 */
function LegacyDataCard({ pending }: { pending: boolean }) {
  const migratePage = useConvexMutation(api.promotions.migrateLegacyPromotions);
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

  return (
    <Card className={pending ? "border-destructive" : undefined}>
      <CardHeader>
        <CardTitle>Datos de la versión anterior</CardTitle>
        <CardDescription>
          {pending
            ? "Hay promociones cargadas con el esquema anterior (por etiqueta o por código). Hasta convertirlas, sus productos se cobran a precio de lista en la caja. La conversión asigna a cada producto la promoción que le tocaba y se puede repetir sin efecto."
            : "La versión anterior guardaba el descuento en cada producto, y después las promociones apuntaban a una etiqueta o a un código. Si quedara algo de eso, la conversión lo pasa al esquema actual (un producto, una promoción); recorre todo el catálogo y se puede repetir sin efecto."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-2">
        <Button
          type="button"
          variant={pending ? "default" : "outline"}
          disabled={migrate.isPending}
          onClick={() => migrate.mutate()}
        >
          {migrate.isPending ? "Convirtiendo…" : "Convertir al esquema actual"}
        </Button>
        {migrate.isSuccess && (
          <p className="text-sm text-muted-foreground">
            {migrate.data === 0
              ? "No había nada que convertir."
              : `Se asignó su promoción a ${migrate.data} productos.`}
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
