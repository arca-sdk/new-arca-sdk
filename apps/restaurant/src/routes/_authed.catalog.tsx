import { useState } from "react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { ConvexError } from "convex/values";
import { Pencil, Plus } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import {
  MenuCategorySelect,
  useMenuCategories,
  useNewItemCategory,
  type MenuCategory,
} from "#/components/menu-category-select";
import { MenuCategoryManager } from "#/components/menu-category-manager";
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@arca-sdk/ui/components/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { useInlineEditor } from "@arca-sdk/ui/components/inline-editor";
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
  centsToPriceInput,
  formatCents,
  parsePriceToCents,
} from "@arca-sdk/core/format";
import {
  DEFAULT_IVA_RATE_ID,
  IVA_RATES,
  ivaRateLabel,
} from "@arca-sdk/core/invoice";

/**
 * The carta is business configuration (prices, IVA, what's on offer), so the
 * page is cashier-only; waiters manage tables and orders, not the menu. The
 * role comes from the _authed layout's beforeLoad, so a waiter is bounced
 * before the page ever renders.
 */
export const Route = createFileRoute("/_authed/catalog")({
  beforeLoad: ({ context }) => {
    if (context.role !== "cashier") throw redirect({ to: "/" });
  },
  component: CatalogPage,
});

function CategoryField({
  value,
  onChange,
  ariaLabel,
}: {
  value: MenuCategory | null;
  onChange: (value: MenuCategory) => void;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const createCategory = useConvexMutation(api.menu.createCategory);
  const create = useMutation({
    mutationFn: (name: string) => createCategory({ name }),
    onSuccess: (category) => {
      onChange(category);
      setOpen(false);
    },
  });
  const error =
    create.error instanceof ConvexError
      ? String(create.error.data)
      : create.error && "No se pudo crear la categoría. Intentá de nuevo.";

  return (
    <div className="flex min-w-0 items-center gap-1">
      <MenuCategorySelect
        value={value}
        onChange={onChange}
        ariaLabel={ariaLabel}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (create.isPending) return;
          if (next) {
            setName("");
            create.reset();
          }
          setOpen(next);
        }}
      >
        <DialogTrigger
          render={<Button type="button" size="icon" variant="outline" />}
          aria-label="Nueva categoría"
          title="Nueva categoría"
        >
          <Plus />
        </DialogTrigger>
        <DialogContent showCloseButton={!create.isPending}>
          <DialogHeader>
            <DialogTitle>Nueva categoría</DialogTitle>
            <DialogDescription>
              La categoría quedará disponible para toda la carta.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              // Portal events also reach the item form.
              event.stopPropagation();
              if (name.trim() && !create.isPending) create.mutate(name);
            }}
          >
            <Field>
              <FieldLabel htmlFor="category-name">
                Nombre de la categoría
              </FieldLabel>
              <Input
                id="category-name"
                autoFocus
                placeholder="Entradas"
                value={name}
                disabled={create.isPending}
                onChange={(event) => {
                  setName(event.target.value);
                  if (create.isError) create.reset();
                }}
              />
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={create.isPending}
                onClick={() => setOpen(false)}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={!name.trim() || create.isPending}>
                {create.isPending ? "Creando…" : "Crear categoría"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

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

function CatalogPage() {
  return (
    /* The queries and mutations need the Clerk identity on the Convex socket. */
    <Authenticated>
      <Catalog />
    </Authenticated>
  );
}

function Catalog() {
  return (
    <div className="flex flex-col gap-6">
      <MenuItemForm />
      <MenuList />
    </div>
  );
}

function MenuItemForm() {
  const [name, setName] = useState("");
  const { category, setCategory } = useNewItemCategory();
  const [price, setPrice] = useState("");
  const [ivaRateId, setIvaRateId] = useState(String(DEFAULT_IVA_RATE_ID));

  const create = useMutation({
    mutationFn: useConvexMutation(api.menu.createMenuItem),
    onSuccess: () => {
      // The category and IVA stay put: loading a carta means entering several
      // items of the same kind in a row, so only the per-item fields reset.
      setName("");
      setPrice("");
    },
  });

  const priceCents = parsePriceToCents(price);
  const canSave =
    category !== null && name.trim() !== "" && priceCents !== undefined;

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave || create.isPending) return;
    create.mutate({
      name: name.trim(),
      category,
      unitPriceCents: priceCents!,
      ivaRateId: Number(ivaRateId),
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Nuevo ítem</CardTitle>
        <CardDescription>
          Agregá platos, bebidas y postres a la carta. El precio es final (IVA
          incluido); la alícuota solo se usa para discriminar el IVA en
          Facturas A y B. Los ítems no se borran: se desactivan, así los
          pedidos viejos conservan su historial.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[2fr_1fr_1fr_auto_auto] sm:items-end">
              <Field>
                <FieldLabel htmlFor="name">Nombre</FieldLabel>
                <Input
                  id="name"
                  autoFocus
                  placeholder="Milanesa con papas"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field className="min-w-0">
                <FieldLabel>Categoría</FieldLabel>
                <CategoryField
                  value={category}
                  onChange={setCategory}
                  ariaLabel="Categoría"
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
                <FieldLabel>IVA (Fact. A/B)</FieldLabel>
                <IvaSelect
                  value={ivaRateId}
                  onChange={setIvaRateId}
                  ariaLabel="Alícuota de IVA"
                />
              </Field>
              <Button type="submit" disabled={!canSave || create.isPending}>
                {create.isPending ? "Guardando…" : "Agregar"}
              </Button>
            </div>
            {price !== "" && priceCents === undefined && (
              <p className="text-sm text-destructive">
                El precio no es válido: usá un monto positivo, por ejemplo
                8450 u 8450,50.
              </p>
            )}
            {create.isError && (
              <p className="text-sm text-destructive">
                {(create.error as Error).message}
              </p>
            )}
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function MenuList() {
  const menuQuery = useQuery(convexQuery(api.menu.listMenu, {}));
  const items = menuQuery.data;
  const { categories, categoriesQuery } = useMenuCategories();
  if (!items || !categories) {
    return (
      <QueryPending
        queries={[menuQuery, categoriesQuery]}
        message="No se pudo cargar la carta."
      />
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Carta ({items.length})</CardTitle>
        <CardAction>
          <MenuCategoryManager categories={categories} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay ítems en la carta. Agregá el primero con el
            formulario de arriba. Cuando un plato deje de ofrecerse,
            desactivalo en lugar de borrarlo: los pedidos viejos conservan su
            historial.
          </p>
        ) : (
          categories.map(({ value, label, archived }) => {
            const inCategory = items.filter((item) => item.category === value);
            if (inCategory.length === 0) return null;
            // Actives first: the carta as served, with the retired dishes
            // (kept for order history) at the bottom of each section.
            const sorted = [...inCategory].sort((a, b) =>
              a.active === b.active
                ? a.name.localeCompare(b.name, "es")
                : a.active
                  ? -1
                  : 1,
            );
            return (
              <CategorySection
                key={value}
                label={label}
                archived={archived}
                items={sorted}
              />
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

function CategorySection({
  label,
  archived,
  items,
}: {
  label: string;
  archived: boolean;
  items: Doc<"menuItems">[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium wrap-anywhere text-muted-foreground">
        {label} {archived && <Badge variant="secondary">Archivada</Badge>}
      </h3>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Nombre</TableHead>
            <TableHead>Categoría</TableHead>
            <TableHead className="text-right">Precio</TableHead>
            <TableHead className="text-right">IVA</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <MenuItemRow key={item._id} item={item} categoryLabel={label} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** The row editor's fields as they open for a stored item. */
function editorValuesOf(item: Doc<"menuItems">) {
  return {
    name: item.name,
    category: item.category,
    price: centsToPriceInput(item.unitPriceCents),
    ivaRateId: String(item.ivaRateId ?? DEFAULT_IVA_RATE_ID),
  };
}

/**
 * One carta row with its own edit state: the row flips between a read view
 * and inline inputs, which fit under its four columns (pos's catalog, with
 * twice as many, edits in a side panel instead), and each row carries its own
 * mutation so an error shows next to the row it belongs to. Activar /
 * Desactivar reuses the same update mutation with the flag flipped —
 * deactivation replaces deletion so order history keeps resolving.
 */
function MenuItemRow({
  item,
  categoryLabel,
}: {
  item: Doc<"menuItems">;
  categoryLabel: string;
}) {
  const [editing, setEditing] = useState(false);
  /** The fields as the editor opened, to tell whether any was changed. */
  const [opened, setOpened] = useState(() => editorValuesOf(item));
  const [name, setName] = useState(opened.name);
  const [category, setCategory] = useState<MenuCategory>(opened.category);
  const [price, setPrice] = useState(opened.price);
  const [ivaRateId, setIvaRateId] = useState(opened.ivaRateId);

  const update = useMutation({
    mutationFn: useConvexMutation(api.menu.updateMenuItem),
    onSuccess: () => setEditing(false),
  });
  /** Separate instance so the toggle's pending/error state is its own. */
  const toggle = useMutation({
    mutationFn: useConvexMutation(api.menu.updateMenuItem),
  });

  const priceCents = parsePriceToCents(price);
  const canSave = name.trim() !== "" && priceCents !== undefined;
  const dirty =
    name !== opened.name ||
    category !== opened.category ||
    price !== opened.price ||
    ivaRateId !== opened.ivaRateId;
  const { editorProps, confirmDialog } = useInlineEditor({
    editing,
    dirty,
    busy: update.isPending,
    itemName: item.name,
    onCancel: () => setEditing(false),
  });

  const error = update.isError
    ? (update.error as Error).message
    : toggle.isError
      ? (toggle.error as Error).message
      : undefined;

  if (!editing) {
    return (
      <TableRow className={item.active ? undefined : "opacity-60"}>
        <TableCell className="font-medium">
          <span className="flex items-center gap-2">
            {item.name}
            {!item.active && <Badge variant="secondary">Inactivo</Badge>}
          </span>
        </TableCell>
        <TableCell className="text-muted-foreground">{categoryLabel}</TableCell>
        <TableCell className="text-right tabular-nums">
          {formatCents(item.unitPriceCents)}
        </TableCell>
        <TableCell className="text-right text-muted-foreground">
          {ivaRateLabel(item.ivaRateId)}
        </TableCell>
        <TableCell className="text-right">
          <div className="flex justify-end gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Editar ${item.name}`}
              onClick={() => {
                const values = editorValuesOf(item);
                setOpened(values);
                setName(values.name);
                setCategory(values.category);
                setPrice(values.price);
                setIvaRateId(values.ivaRateId);
                setEditing(true);
              }}
            >
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={toggle.isPending}
              onClick={() =>
                toggle.mutate({
                  menuItemId: item._id,
                  name: item.name,
                  category: item.category,
                  unitPriceCents: item.unitPriceCents,
                  ivaRateId: item.ivaRateId,
                  active: !item.active,
                })
              }
            >
              {toggle.isPending
                ? "…"
                : item.active
                  ? "Desactivar"
                  : "Activar"}
            </Button>
          </div>
          {error && (
            <p className="mt-1 text-right text-sm text-destructive">{error}</p>
          )}
        </TableCell>
      </TableRow>
    );
  }

  return (
    <TableRow {...editorProps}>
      <TableCell>
        <Input
          value={name}
          aria-label={`Nombre de ${item.name}`}
          onChange={(event) => setName(event.target.value)}
        />
      </TableCell>
      <TableCell>
        <CategoryField
          value={category}
          onChange={setCategory}
          ariaLabel={`Categoría de ${item.name}`}
        />
      </TableCell>
      <TableCell>
        <Input
          className="text-right"
          inputMode="decimal"
          value={price}
          aria-label={`Precio de ${item.name}`}
          onChange={(event) => setPrice(event.target.value)}
          aria-invalid={priceCents === undefined}
        />
      </TableCell>
      <TableCell>
        <IvaSelect
          value={ivaRateId}
          onChange={setIvaRateId}
          ariaLabel={`IVA de ${item.name}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            disabled={!canSave || update.isPending}
            onClick={() =>
              update.mutate({
                menuItemId: item._id,
                name: name.trim(),
                category,
                unitPriceCents: priceCents!,
                ivaRateId: Number(ivaRateId),
                active: item.active,
              })
            }
          >
            {update.isPending ? "…" : "Guardar"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setEditing(false)}
            disabled={update.isPending}
          >
            Cancelar
          </Button>
        </div>
        {update.isError && (
          <p className="mt-1 text-right text-sm text-destructive">
            {(update.error as Error).message}
          </p>
        )}
        {confirmDialog}
      </TableCell>
    </TableRow>
  );
}
