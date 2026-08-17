import { useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { Printer } from "lucide-react";
import JsBarcode from "jsbarcode";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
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
import { ivaRateLabel } from "@arca-sdk/core/invoice";
import {
  barcodeFormat,
  chunkIntoPages,
  DEFAULT_PRESET_KEY,
  netPriceCents,
  presetByKey,
  SHEET_PRESETS,
  type SheetPreset,
} from "#/lib/labels.ts";

export const Route = createFileRoute("/_authed/labels")({
  component: LabelsPage,
});

const currency = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
});

const PRESET_STORAGE_KEY = "label-sheet-preset";

function storedPresetKey(): string {
  if (typeof window === "undefined") return DEFAULT_PRESET_KEY;
  return window.localStorage.getItem(PRESET_STORAGE_KEY) ?? DEFAULT_PRESET_KEY;
}

const presetItems = SHEET_PRESETS.map((preset) => ({
  label: preset.name,
  value: preset.key,
}));

function LabelsPage() {
  return (
    /* The product query needs the Clerk identity on the Convex socket. */
    <Authenticated>
      <Labels />
    </Authenticated>
  );
}

function Labels() {
  const { data: products } = useQuery(
    convexQuery(api.products.listProducts, {}),
  );
  const [filter, setFilter] = useState("");
  /** Product → number of label copies to print. */
  const [copies, setCopies] = useState<Map<Id<"products">, number>>(new Map());
  const [presetKey, setPresetKey] = useState(storedPresetKey);
  const preset = presetByKey(presetKey);

  function onPresetChange(value: string | null) {
    if (!value) return;
    setPresetKey(value);
    window.localStorage.setItem(PRESET_STORAGE_KEY, value);
  }

  function setCopyCount(id: Id<"products">, raw: string) {
    const next = new Map(copies);
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isInteger(value) || value <= 0) {
      next.delete(id);
    } else {
      next.set(id, Math.min(value, 999));
    }
    setCopies(next);
  }

  if (!products) {
    return <p className="text-sm text-muted-foreground">Cargando…</p>;
  }

  const query = filter.trim().toLowerCase();
  const visible =
    query === ""
      ? products
      : products.filter(
          (p) =>
            p.name.toLowerCase().includes(query) || p.barcode.includes(query),
        );

  /** The selection expanded to one entry per physical label, in catalog order. */
  const labels = products.flatMap((product) => {
    const count = copies.get(product._id) ?? 0;
    return Array.from({ length: count }, () => product);
  });
  const pages = chunkIntoPages(labels, preset.cols * preset.rows);

  return (
    <div className="flex flex-col gap-6">
      <Card className="print:hidden">
        <CardHeader>
          <CardTitle>Etiquetas de góndola</CardTitle>
          <CardDescription>
            Elegí cuántas etiquetas imprimir de cada producto: cada una lleva
            el código de barras, el nombre, el precio final y el precio sin
            IVA. Se imprimen en hojas A4 comunes o autoadhesivas desde el
            diálogo de impresión del navegador; imprimí al 100% de escala
            (&ldquo;sin ajustar a página&rdquo;) para que la grilla coincida
            con las etiquetas de la hoja.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            {products.length > 0 && (
              <Input
                placeholder="Filtrar por nombre o código…"
                aria-label="Filtrar catálogo"
                className="sm:max-w-xs"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            )}
            <Select
              items={presetItems}
              value={presetKey}
              onValueChange={(next) => onPresetChange(next as string)}
            >
              <SelectTrigger className="w-56" aria-label="Formato de hoja">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {presetItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="ml-auto flex items-center gap-3">
              <span className="text-sm text-muted-foreground tabular-nums">
                {labels.length === 0
                  ? "Sin etiquetas"
                  : `${labels.length} etiqueta${labels.length === 1 ? "" : "s"} · ${pages.length} hoja${pages.length === 1 ? "" : "s"}`}
              </span>
              <Button
                type="button"
                disabled={labels.length === 0}
                onClick={() => window.print()}
              >
                <Printer /> Imprimir
              </Button>
            </div>
          </div>
          {products.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Todavía no hay productos. Cargalos desde el catálogo.
            </p>
          ) : visible.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ningún producto coincide con «{filter.trim()}».
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Código</TableHead>
                  <TableHead>Nombre</TableHead>
                  <TableHead className="text-right">Precio</TableHead>
                  <TableHead className="text-right">Sin IVA</TableHead>
                  <TableHead className="text-right">IVA</TableHead>
                  <TableHead className="w-28 text-right">Etiquetas</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((product) => (
                  <TableRow key={product._id}>
                    <TableCell className="font-mono">
                      {product.barcode}
                    </TableCell>
                    <TableCell className="font-medium">
                      {product.name}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {currency.format(product.unitPriceCents / 100)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {currency.format(
                        netPriceCents(
                          product.unitPriceCents,
                          product.ivaRateId,
                        ) / 100,
                      )}
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {ivaRateLabel(product.ivaRateId)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Input
                        className="ml-auto w-20 text-right"
                        inputMode="numeric"
                        placeholder="0"
                        aria-label={`Etiquetas de ${product.name}`}
                        value={String(copies.get(product._id) ?? "")}
                        onChange={(event) =>
                          setCopyCount(product._id, event.target.value)
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {pages.length > 0 && (
        <section className="flex flex-col gap-2 print:contents">
          <h2 className="text-sm font-medium text-muted-foreground print:hidden">
            Vista previa (tamaño real)
          </h2>
          <div className="overflow-auto rounded-lg border bg-muted/40 p-4 print:contents">
            <div className="flex w-max flex-col gap-4 print:contents">
              {pages.map((page, index) => (
                <LabelSheet
                  key={index}
                  page={page}
                  preset={preset}
                  isLast={index === pages.length - 1}
                />
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/** One A4 page: a mm-exact grid so the cells land on the sticker positions. */
function LabelSheet({
  page,
  preset,
  isLast,
}: {
  page: Doc<"products">[];
  preset: SheetPreset;
  isLast: boolean;
}) {
  return (
    <div
      className="label-sheet grid content-start justify-start bg-white text-black shadow-sm print:shadow-none"
      style={{
        width: "210mm",
        height: "297mm",
        padding: `${preset.marginYMm}mm ${preset.marginXMm}mm`,
        gridTemplateColumns: `repeat(${preset.cols}, ${preset.labelWidthMm}mm)`,
        gridAutoRows: `${preset.labelHeightMm}mm`,
        columnGap: `${preset.gapXMm}mm`,
        rowGap: `${preset.gapYMm}mm`,
        breakAfter: isLast ? "auto" : "page",
      }}
    >
      {page.map((product, index) => (
        <ProductLabel key={index} product={product} preset={preset} />
      ))}
    </div>
  );
}

function ProductLabel({
  product,
  preset,
}: {
  product: Doc<"products">;
  preset: SheetPreset;
}) {
  /* The 65-per-sheet cells (21,2 mm tall) need tighter type than the rest. */
  const small = preset.labelHeightMm < 26;
  const net = netPriceCents(product.unitPriceCents, product.ivaRateId);
  return (
    <div
      className="flex flex-col items-center overflow-hidden px-[2mm] py-[1mm] text-center"
      style={{ breakInside: "avoid" }}
    >
      <div
        className={`w-full truncate leading-tight ${small ? "text-[6pt]" : "text-[8pt]"}`}
      >
        {product.name}
      </div>
      <BarcodeSvg
        value={product.barcode}
        heightMm={small ? 6 : preset.labelHeightMm < 32 ? 10 : 14}
      />
      <div
        className={`w-full truncate font-mono leading-tight ${small ? "text-[5pt]" : "text-[6pt]"}`}
      >
        {product.barcode}
      </div>
      <div className="flex w-full items-baseline justify-center gap-[1.5mm]">
        <span
          className={`font-bold leading-tight ${small ? "text-[9pt]" : "text-[12pt]"}`}
        >
          {currency.format(product.unitPriceCents / 100)}
        </span>
        <span className={small ? "text-[5pt]" : "text-[6.5pt]"}>
          sin IVA {currency.format(net / 100)}
        </span>
      </div>
    </div>
  );
}

/**
 * Renders the barcode into an SVG sized in mm via its viewBox, keeping a
 * white background and side padding as the scanner's quiet zone. If the code
 * can't be encoded at all, the label falls back to the plain text so the
 * sheet still prints.
 */
function BarcodeSvg({ value, heightMm }: { value: string; heightMm: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let valid = true;
    const render = (format: "EAN13" | "CODE128") => {
      JsBarcode(el, value, {
        format,
        displayValue: false,
        margin: 0,
        valid: (ok) => {
          valid = ok;
        },
      });
      return valid;
    };
    try {
      // An EAN that JsBarcode still rejects retries as Code 128 before
      // giving up, so one odd product never blocks the whole sheet.
      if (!render(barcodeFormat(value)) && !render("CODE128")) {
        setFailed(true);
        return;
      }
      // JsBarcode sizes the SVG in px; moving that into the viewBox lets
      // CSS scale it to the label's mm box without redrawing.
      const width = Number.parseFloat(el.getAttribute("width") ?? "");
      const height = Number.parseFloat(el.getAttribute("height") ?? "");
      if (Number.isFinite(width) && Number.isFinite(height)) {
        el.setAttribute("viewBox", `0 0 ${width} ${height}`);
        el.removeAttribute("width");
        el.removeAttribute("height");
      }
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [value]);

  if (failed) {
    return (
      <div className="flex w-full flex-1 items-center justify-center font-mono text-[6pt]">
        {value}
      </div>
    );
  }
  return (
    <svg
      ref={ref}
      className="w-full"
      style={{ height: `${heightMm}mm` }}
      preserveAspectRatio="none"
      aria-label={`Código de barras ${value}`}
    />
  );
}
