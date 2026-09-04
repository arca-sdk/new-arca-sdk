import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { Printer } from "lucide-react";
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
import {
  ivaRateLabel,
  netFromGrossCents,
  pricePerKiloCents,
} from "@arca-sdk/core/invoice";
import { formatCents, formatGrams } from "@arca-sdk/core/format";
import {
  barcodeFormat,
  barcodeModules,
  quietZoneModules,
} from "#/lib/barcode.ts";
import {
  chunkIntoPages,
  DEFAULT_PRESET_KEY,
  presetByKey,
  SHEET_PRESETS,
  type SheetPreset,
} from "#/lib/labels.ts";

export const Route = createFileRoute("/_authed/labels")({
  component: LabelsPage,
});

const PRESET_STORAGE_KEY = "label-sheet-preset";
const BORDERS_STORAGE_KEY = "label-borders";

function storedPresetKey(): string {
  if (typeof window === "undefined") return DEFAULT_PRESET_KEY;
  return window.localStorage.getItem(PRESET_STORAGE_KEY) ?? DEFAULT_PRESET_KEY;
}

/**
 * Cut guides default to on: plain A4 paper is the common case and the lines
 * show where to cut. Adhesive sheets are pre-cut, so there they're turned off.
 */
function storedBorders(): boolean {
  if (typeof window === "undefined") return true;
  return window.localStorage.getItem(BORDERS_STORAGE_KEY) !== "off";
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
  const [borders, setBorders] = useState(storedBorders);
  const preset = presetByKey(presetKey);

  function onPresetChange(value: string | null) {
    if (!value) return;
    setPresetKey(value);
    window.localStorage.setItem(PRESET_STORAGE_KEY, value);
  }

  function onBordersChange(next: boolean) {
    setBorders(next);
    window.localStorage.setItem(BORDERS_STORAGE_KEY, next ? "on" : "off");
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
            p.name.toLowerCase().includes(query) ||
            p.barcode.toLowerCase().includes(query),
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
            el código de barras, el nombre, el precio final, el precio sin
            IVA y, si el producto tiene peso cargado, el peso y el precio por
            kilo. Se imprimen en hojas A4 comunes o autoadhesivas desde el
            diálogo de impresión del navegador; imprimí al 100% de escala
            (&ldquo;sin ajustar a página&rdquo;) para que la grilla coincida
            con las etiquetas de la hoja. En papel común, los bordes marcan
            por dónde cortar.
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
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={borders}
                onChange={(event) => onBordersChange(event.target.checked)}
              />
              Bordes para cortar
            </label>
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
                  <TableHead className="text-right">Peso</TableHead>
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
                      {formatCents(product.unitPriceCents)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatCents(
                        netFromGrossCents(
                          product.unitPriceCents,
                          product.ivaRateId,
                        ),
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {product.weightGrams === undefined
                        ? "—"
                        : `${formatGrams(product.weightGrams)} · ${formatCents(pricePerKiloCents(product.unitPriceCents, product.weightGrams))}/kg`}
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
                  borders={borders}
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
  borders,
  isLast,
}: {
  page: Doc<"products">[];
  preset: SheetPreset;
  borders: boolean;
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
        <ProductLabel
          key={index}
          product={product}
          preset={preset}
          border={borders}
        />
      ))}
    </div>
  );
}

function ProductLabel({
  product,
  preset,
  border,
}: {
  product: Doc<"products">;
  preset: SheetPreset;
  /** Draw a thin cut guide around the cell (for plain, non-adhesive paper). */
  border: boolean;
}) {
  /* The 65-per-sheet cells (21,2 mm tall) need tighter type than the rest. */
  const small = preset.labelHeightMm < 26;
  const net = netFromGrossCents(product.unitPriceCents, product.ivaRateId);
  return (
    <div
      /* border-box: the guide sits inside the mm-exact cell, so the grid
         doesn't grow and adjacent guides meet on the cut line. */
      className={`flex flex-col items-center overflow-hidden px-[2mm] py-[1mm] text-center ${border ? "border-[0.2mm] border-neutral-400" : ""}`}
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
          {formatCents(product.unitPriceCents)}
        </span>
        <span className={small ? "text-[5pt]" : "text-[6.5pt]"}>
          sin IVA {formatCents(net)}
        </span>
      </div>
      {product.weightGrams !== undefined && (
        <div
          className={`w-full truncate leading-tight ${small ? "text-[5pt]" : "text-[6.5pt]"}`}
        >
          {formatGrams(product.weightGrams)} ·{" "}
          {formatCents(
            pricePerKiloCents(product.unitPriceCents, product.weightGrams),
          )}
          /kg
        </div>
      )}
    </div>
  );
}

/**
 * One module (the narrowest bar) in millimetres. 0.33 mm is GS1's nominal
 * (100%) EAN-13 magnification. With its quiet zones an EAN-13 is 113
 * modules ≈ 37,3 mm; in the 65-label sheet's 38,1 mm cells (34,1 mm inside
 * the padding) `max-w-full` shrinks it to ≈ 0,30 mm modules — 91%, still
 * above GS1's 80% floor. Longer Code 128 symbols shrink the same way.
 */
const BAR_MODULE_MM = 0.33;

/**
 * Renders the barcode as plain SVG rects from the encoder's module string.
 * The quiet zones are part of the drawing (a white margin on each side), so
 * they scale with the bars and can't be eaten by a cut guide or the cell
 * edge. If the code can't be encoded, the label falls back to the plain
 * text so the sheet still prints.
 */
function BarcodeSvg({ value, heightMm }: { value: string; heightMm: number }) {
  const modules = barcodeModules(value);
  if (!modules) {
    return (
      <div className="flex w-full flex-1 items-center justify-center font-mono text-[6pt]">
        {value}
      </div>
    );
  }
  const quiet = quietZoneModules(barcodeFormat(value));
  const totalModules = quiet.left + modules.length + quiet.right;
  const bars: { x: number; width: number }[] = [];
  for (let x = 0; x < modules.length; x++) {
    if (modules[x] === "1") {
      const start = x;
      while (modules[x + 1] === "1") x++;
      bars.push({ x: quiet.left + start, width: x - start + 1 });
    }
  }
  return (
    <svg
      viewBox={`0 0 ${totalModules} 10`}
      preserveAspectRatio="none"
      className="max-w-full"
      style={{
        width: `${totalModules * BAR_MODULE_MM}mm`,
        height: `${heightMm}mm`,
      }}
      role="img"
      aria-label={`Código de barras ${value}`}
    >
      <rect x={0} y={0} width={totalModules} height={10} fill="white" />
      {bars.map((bar) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={0}
          width={bar.width}
          height={10}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
