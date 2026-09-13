import { DEFAULT_IVA_RATE_ID } from "@arca-sdk/core/invoice";
import { readDbf, type DbfRecord } from "./dbf.ts";

/**
 * Import of the legacy point-of-sale catalog (`ARTICULOS.DBF`, a Visual
 * FoxPro table). Only the columns the POS understands are mapped:
 *
 *   EAN → barcode · NOMLARGO → name · PRECVTA → unitPriceCents ·
 *   IVA (1 = 21%, 2 = 10,5%, 3 = 0%) → ivaRateId · STOCK → stockQuantity
 *
 * Rows flagged deleted (record marker or BORRADO) are skipped and a barcode
 * that appears twice keeps its most recently modified row (ULTMODI).
 */

/** One product ready for products.importProducts. */
export interface LegacyProduct {
  barcode: string;
  name: string;
  unitPriceCents: number;
  ivaRateId: number;
  /** Absent when the legacy count is 0: the POS then leaves stock untracked. */
  stockQuantity?: number;
}

export interface LegacyCatalog {
  products: LegacyProduct[];
  /** Rows in the file, including the skipped ones. */
  total: number;
  /** Rows skipped for being deleted in the legacy system. */
  deleted: number;
  /** Rows dropped because a newer row had the same barcode. */
  duplicates: number;
  /** Rows without a usable barcode, name or price; never imported. */
  invalid: { barcode: string; name: string; reason: string }[];
  /** Products whose legacy IVA code was empty, imported at the default rate. */
  withoutIva: number;
  /** Products sold by weight (TIPOVTA = 3); the POS has no per-kg pricing. */
  weighed: number;
  /** Products whose legacy stock is negative (oversold in the old system). */
  negativeStock: number;
}

/** Legacy IVA.DBF codes → AlicIva ids (§3.4 of the WSFEv1 manual). */
const LEGACY_IVA_TO_RATE_ID: Record<number, number> = {
  1: 5, // Tasa 21%
  2: 4, // Tasa 10,5%
  3: 3, // (Sin Tasa)
};

const REQUIRED_COLUMNS = [
  "EAN",
  "NOMLARGO",
  "PRECVTA",
  "IVA",
  "STOCK",
  "BORRADO",
  "ULTMODI",
];

const WEIGHED_SALE_TYPE = 3;

export function parseLegacyCatalog(buffer: ArrayBuffer): LegacyCatalog {
  const table = readDbf(buffer, { decodeText: decodeLegacyText });
  const present = new Set(table.fields.map((f) => f.name));
  const missing = REQUIRED_COLUMNS.filter((c) => !present.has(c));
  if (missing.length > 0) {
    throw new Error(
      `El archivo no parece ser ARTICULOS.DBF: faltan las columnas ${missing.join(", ")}.`,
    );
  }

  const result: LegacyCatalog = {
    products: [],
    total: table.records.length,
    deleted: 0,
    duplicates: 0,
    invalid: [],
    withoutIva: 0,
    weighed: 0,
    negativeStock: 0,
  };

  /** Latest row per barcode; later rows of the same ULTMODI win. */
  const byBarcode = new Map<string, { record: DbfRecord; modified: string }>();
  for (const record of table.records) {
    if (record.deleted || record.values.BORRADO === true) {
      result.deleted++;
      continue;
    }
    const barcode = text(record, "EAN");
    if (barcode === "") {
      result.invalid.push({ barcode, name: text(record, "NOMLARGO"), reason: "sin código" });
      continue;
    }
    const modified = text(record, "ULTMODI");
    const previous = byBarcode.get(barcode);
    if (previous) {
      result.duplicates++;
      if (previous.modified > modified) continue;
    }
    byBarcode.set(barcode, { record, modified });
  }

  for (const [barcode, { record }] of byBarcode) {
    const name = text(record, "NOMLARGO").replace(/\s+/g, " ");
    const price = record.values.PRECVTA;
    const unitPriceCents = typeof price === "number" ? Math.round(price * 100) : NaN;
    if (name === "") {
      result.invalid.push({ barcode, name, reason: "sin nombre" });
      continue;
    }
    if (!Number.isInteger(unitPriceCents) || unitPriceCents <= 0) {
      result.invalid.push({ barcode, name, reason: "precio inválido" });
      continue;
    }

    const legacyIva = record.values.IVA;
    const ivaRateId =
      typeof legacyIva === "number" ? LEGACY_IVA_TO_RATE_ID[legacyIva] : undefined;
    if (ivaRateId === undefined) result.withoutIva++;
    if (record.values.TIPOVTA === WEIGHED_SALE_TYPE) result.weighed++;

    const stock = record.values.STOCK;
    const stockQuantity =
      typeof stock === "number" && Number.isInteger(stock) && stock !== 0 ? stock : undefined;
    if (stockQuantity !== undefined && stockQuantity < 0) result.negativeStock++;

    result.products.push({
      barcode,
      name,
      unitPriceCents,
      ivaRateId: ivaRateId ?? DEFAULT_IVA_RATE_ID,
      ...(stockQuantity !== undefined ? { stockQuantity } : {}),
    });
  }

  return result;
}

function text(record: DbfRecord, column: string): string {
  const value = record.values[column];
  return typeof value === "string" ? value.trim() : "";
}

let decoders: { gbk: TextDecoder; cp1252: TextDecoder } | undefined;

/**
 * The legacy system ran on a Chinese-locale Windows, so a few names were
 * typed with the GBK code page (é → A8 A6) while the rest use Windows-1252
 * (Ñ → D1). GBK is tried first: when the bytes are valid GBK *and* decode to
 * Latin characters, that reading is kept; a CJK result means they were
 * really single-byte Latin characters that happened to pair up.
 */
export function decodeLegacyText(bytes: Uint8Array): string {
  // Built on first use so importing this module (e.g. during SSR) never
  // depends on the runtime shipping the GBK table.
  decoders ??= {
    gbk: new TextDecoder("gbk", { fatal: true }),
    cp1252: new TextDecoder("windows-1252"),
  };
  if (bytes.every((b) => b < 0x80)) return decoders.cp1252.decode(bytes);
  try {
    const decoded = decoders.gbk.decode(bytes);
    if (/^[\u0020-\u024f]*$/.test(decoded)) return decoded;
  } catch {
    // Not valid GBK: fall through.
  }
  return decoders.cp1252.decode(bytes);
}
