import { describe, expect, it } from "vitest";
import { parseLegacyCatalog } from "./legacy-catalog.ts";

/**
 * Builds a Visual FoxPro table in memory with the ARTICULOS columns the
 * importer reads (plus the `_NullFlags` system column VFP always appends).
 */
type Row = {
  ean: string;
  name: string | Uint8Array;
  saleType?: number;
  price: number;
  iva?: number;
  deleted?: boolean;
  erased?: boolean;
  modified?: string;
  stock?: number;
};

const FIELDS = [
  { name: "EAN", type: "C", length: 13 },
  { name: "NOMLARGO", type: "C", length: 50 },
  { name: "TIPOVTA", type: "N", length: 1 },
  { name: "PRECVTA", type: "B", length: 8, decimals: 2 },
  { name: "IVA", type: "N", length: 1 },
  { name: "BORRADO", type: "L", length: 1 },
  { name: "ULTMODI", type: "D", length: 8 },
  { name: "STOCK", type: "I", length: 4 },
  { name: "_NullFlags", type: "0", length: 1, system: true },
];

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function padded(value: Uint8Array | string, length: number, align: "left" | "right" = "left") {
  const bytes = typeof value === "string" ? latin1(value) : value;
  const out = new Uint8Array(length).fill(0x20);
  out.set(bytes.subarray(0, length), align === "left" ? 0 : length - bytes.length);
  return out;
}

function buildDbf(rows: Row[]): ArrayBuffer {
  const recordLength = 1 + FIELDS.reduce((sum, f) => sum + f.length, 0);
  const headerLength = 32 + FIELDS.length * 32 + 1;
  const buffer = new ArrayBuffer(headerLength + rows.length * recordLength + 1);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  bytes[0] = 0x30;
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  FIELDS.forEach((field, i) => {
    const at = 32 + i * 32;
    bytes.set(latin1(field.name), at);
    bytes[at + 11] = field.type.charCodeAt(0);
    bytes[at + 16] = field.length;
    bytes[at + 17] = field.decimals ?? 0;
    bytes[at + 18] = field.system ? 0x05 : 0;
  });
  bytes[32 + FIELDS.length * 32] = 0x0d;

  rows.forEach((row, i) => {
    let at = headerLength + i * recordLength;
    bytes[at++] = row.deleted ? 0x2a : 0x20;
    bytes.set(padded(row.ean, 13), at); at += 13;
    bytes.set(padded(row.name, 50), at); at += 50;
    bytes.set(padded(String(row.saleType ?? 1), 1, "right"), at); at += 1;
    view.setFloat64(at, row.price, true); at += 8;
    bytes.set(padded(String(row.iva ?? 1), 1, "right"), at); at += 1;
    bytes[at++] = row.erased ? 0x54 : 0x46;
    bytes.set(padded(row.modified ?? "", 8), at); at += 8;
    view.setInt32(at, row.stock ?? 0, true); at += 4;
    bytes[at++] = 0;
  });
  bytes[buffer.byteLength - 1] = 0x1a;
  return buffer;
}

describe("parseLegacyCatalog", () => {
  it("maps a row to a product with prices in cents and the AlicIva id", () => {
    const { products, ...summary } = parseLegacyCatalog(
      buildDbf([{ ean: "7790001000101", name: "YERBA MATE 1 KG ", price: 8450.5, iva: 2, stock: 12 }]),
    );
    expect(products).toEqual([
      { barcode: "7790001000101", name: "YERBA MATE 1 KG", unitPriceCents: 845_050, ivaRateId: 4, stockQuantity: 12 },
    ]);
    expect(summary).toMatchObject({ total: 1, deleted: 0, duplicates: 0, invalid: [], withoutIva: 0 });
  });

  it("maps the three legacy IVA codes and falls back to 21% when the code is empty", () => {
    const { products, withoutIva } = parseLegacyCatalog(
      buildDbf([
        { ean: "1", name: "A", price: 1, iva: 1 },
        { ean: "2", name: "B", price: 1, iva: 2 },
        { ean: "3", name: "C", price: 1, iva: 3 },
        { ean: "4", name: "D", price: 1, iva: 0 },
      ]),
    );
    expect(products.map((p) => p.ivaRateId)).toEqual([5, 4, 3, 5]);
    expect(withoutIva).toBe(1);
  });

  it("skips rows deleted by the record marker or by the BORRADO flag", () => {
    const { products, deleted } = parseLegacyCatalog(
      buildDbf([
        { ean: "1", name: "MARKED", price: 1, deleted: true },
        { ean: "2", name: "FLAGGED", price: 1, erased: true },
        { ean: "3", name: "KEPT", price: 1 },
      ]),
    );
    expect(products.map((p) => p.name)).toEqual(["KEPT"]);
    expect(deleted).toBe(2);
  });

  it("keeps the most recently modified row when a barcode repeats", () => {
    const { products, duplicates } = parseLegacyCatalog(
      buildDbf([
        { ean: "7790000000001", name: "NEW", price: 20, modified: "20260101" },
        { ean: "7790000000001", name: "OLD", price: 10, modified: "20190101" },
        { ean: "7790000000001", name: "OLDEST", price: 5, modified: "" },
      ]),
    );
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({ name: "NEW", unitPriceCents: 2000 });
    expect(duplicates).toBe(2);
  });

  it("leaves stock untracked at zero and counts oversold products", () => {
    const { products, negativeStock } = parseLegacyCatalog(
      buildDbf([
        { ean: "1", name: "ZERO", price: 1, stock: 0 },
        { ean: "2", name: "OVERSOLD", price: 1, stock: -3 },
      ]),
    );
    expect(products[0]).not.toHaveProperty("stockQuantity");
    expect(products[1]?.stockQuantity).toBe(-3);
    expect(negativeStock).toBe(1);
  });

  it("decodes names typed in Windows-1252 and in GBK, and collapses runs of spaces", () => {
    const { products } = parseLegacyCatalog(
      buildDbf([
        { ean: "1", name: latin1("JALAPE\xd1O  70 G"), price: 1 },
        { ean: "2", name: Uint8Array.of(0x54, 0xa8, 0xa6, 0x20, 0x43, 0x48, 0x41), price: 1 },
      ]),
    );
    expect(products.map((p) => p.name)).toEqual(["JALAPEÑO 70 G", "Té CHA"]);
  });

  it("reports weighed products and rejects rows without a usable price", () => {
    const { products, weighed, invalid } = parseLegacyCatalog(
      buildDbf([
        { ean: "2000069", name: "QUESO CREMOSO", price: 12000, saleType: 3 },
        { ean: "9", name: "FREE", price: 0 },
      ]),
    );
    expect(products.map((p) => p.barcode)).toEqual(["2000069"]);
    expect(weighed).toBe(1);
    expect(invalid).toEqual([{ barcode: "9", name: "FREE", reason: "precio inválido" }]);
  });

  it("rejects a table that is not ARTICULOS", () => {
    const other = buildDbf([]);
    // Rename the first column so a required one goes missing.
    new Uint8Array(other).set(latin1("CODCLI\0\0\0\0\0"), 32);
    expect(() => parseLegacyCatalog(other)).toThrow(/faltan las columnas EAN/);
  });
});

describe("readDbf", () => {
  it("rejects a file whose record area is shorter than the header declares", () => {
    const whole = buildDbf([{ ean: "1", name: "A", price: 1 }, { ean: "2", name: "B", price: 1 }]);
    const truncated = whole.slice(0, whole.byteLength - 40);
    expect(() => parseLegacyCatalog(truncated)).toThrow(/truncado/);
  });
});
