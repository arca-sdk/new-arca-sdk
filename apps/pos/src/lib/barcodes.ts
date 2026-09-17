import type { ProductDiscount } from "@arca-sdk/core/invoice";

/**
 * Barcode resolution shared by the browser (scan → ticket line) and the
 * server (ticket → priced lines), so the price a label carries is derived
 * the same way on both sides and never trusted from the client.
 *
 * Two things happen here:
 *
 * 1. Tolerant lookup of ordinary codes: scanners pad EAN-8/UPC to 13 digits
 *    or drop leading zeros, and short in-store codes ("11111") may have been
 *    printed as a padded EAN with a check digit. `lookupCandidates` lists the
 *    spellings under which the catalog might hold the product.
 *
 * 2. Labels printed by the store's scale (Systel Cuora Max and similar). The
 *    scale prints an EAN-13 built from a 12-character template plus a check
 *    digit, e.g. `200PPPIIII00`: fixed digits, the article's PLU (P), the
 *    total amount (I) or the quantity (C). The catalog stores such an article
 *    under header + PLU (`200209`), which is what the legacy POS did too.
 */

/** A scale label layout, as shown in the scale's "Configuración EAN-13" menu. */
export interface ScaleTemplate {
  /**
   * 12 characters. Digits are fixed; P = PLU, I = importe (total amount),
   * C = cantidad (kg or units); any other letter (S, B, A…) is a digit the
   * POS ignores.
   */
  template: string;
  /** Decimal places the scale prints inside the I field (0–2). */
  amountDecimals: number;
  /** Decimal places inside the C field (0–3; 3 = kg with grams). */
  quantityDecimals: number;
}

export const TEMPLATE_LENGTH = 12;

/** Why a template is unusable, or undefined when it is fine. */
export function validateScaleTemplate(
  template: ScaleTemplate,
): string | undefined {
  const text = template.template;
  if (text.length !== TEMPLATE_LENGTH) {
    return `La plantilla debe tener ${TEMPLATE_LENGTH} caracteres; el dígito de control lo agrega la balanza.`;
  }
  if (!/^[0-9A-Z]+$/.test(text)) {
    return "La plantilla solo admite dígitos fijos y letras mayúsculas (P, I, C, S, B, A).";
  }
  if (!text.includes("P")) {
    return "La plantilla necesita al menos una P (código PLU del artículo).";
  }
  for (const field of ["P", "I", "C"]) {
    if (!contiguous(text, field)) return `Las ${field} deben ir todas juntas.`;
  }
  if (!isDecimals(template.amountDecimals, 2)) {
    return "Los decimales del importe deben ser 0, 1 o 2.";
  }
  if (!isDecimals(template.quantityDecimals, 3)) {
    return "Los decimales de la cantidad deben estar entre 0 y 3.";
  }
  return undefined;
}

function contiguous(text: string, letter: string): boolean {
  const first = text.indexOf(letter);
  if (first === -1) return true;
  const last = text.lastIndexOf(letter);
  return !text.slice(first, last + 1).split("").some((c) => c !== letter);
}

function isDecimals(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

/** GS1 check digit of the 12 digits before it (EAN-13) or the 7 (EAN-8). */
export function gs1CheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    // The rightmost digit before the check weighs 3, alternating leftwards.
    const weight = (digits.length - i) % 2 === 1 ? 3 : 1;
    sum += Number(digits[i]) * weight;
  }
  return (10 - (sum % 10)) % 10;
}

function hasValidCheckDigit(code: string): boolean {
  const body = code.slice(0, -1);
  return gs1CheckDigit(body) === Number(code[code.length - 1]);
}

/**
 * The spellings under which the catalog may hold a scanned code, most
 * literal first: as scanned, without leading zeros, zero-padded to 13, and
 * (for a valid EAN-13/EAN-8) without its check digit, since a short in-store
 * code printed as an EAN comes back padded and with a check digit appended.
 */
export function lookupCandidates(code: string): string[] {
  const candidates: string[] = [];
  const add = (candidate: string) => {
    if (candidate !== "" && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };
  add(code);
  if (!/^\d+$/.test(code)) return candidates;
  add(code.replace(/^0+/, ""));
  if (code.length < 13) add(code.padStart(13, "0"));
  if ((code.length === 13 || code.length === 8) && hasValidCheckDigit(code)) {
    const body = code.slice(0, -1);
    add(body);
    add(body.replace(/^0+/, ""));
  }
  return candidates;
}

/** What a scale label encodes once matched against a template. */
export interface ScaleScan {
  template: ScaleTemplate;
  /** Header digits + PLU: the barcode the catalog stores the article under. */
  catalogBarcode: string;
  /** The label's total, in cents, when the template has an I field. */
  amountCents?: number;
  /** The label's quantity (kg or units) when the template has a C field. */
  quantity?: number;
}

/**
 * Matches a 13-digit code with a valid check digit against the templates,
 * first match wins. Invalid templates are skipped rather than failing every
 * scan.
 */
export function parseScaleBarcode(
  code: string,
  templates: readonly ScaleTemplate[],
): ScaleScan | undefined {
  if (!/^\d{13}$/.test(code) || !hasValidCheckDigit(code)) return undefined;
  for (const template of templates) {
    if (validateScaleTemplate(template)) continue;
    const scan = matchTemplate(code, template);
    if (scan) return scan;
  }
  return undefined;
}

function matchTemplate(
  code: string,
  template: ScaleTemplate,
): ScaleScan | undefined {
  let header = "";
  let plu = "";
  let amount = "";
  let quantity = "";
  for (let i = 0; i < TEMPLATE_LENGTH; i++) {
    const expected = template.template[i]!;
    const digit = code[i]!;
    if (/\d/.test(expected)) {
      if (expected !== digit) return undefined;
      // Only the fixed digits before the PLU make up the catalog key.
      if (plu === "") header += digit;
    } else if (expected === "P") plu += digit;
    else if (expected === "I") amount += digit;
    else if (expected === "C") quantity += digit;
  }
  const scan: ScaleScan = { template, catalogBarcode: header + plu };
  if (amount !== "") {
    scan.amountCents = Number(amount) * 10 ** (2 - template.amountDecimals);
  }
  if (quantity !== "") {
    scan.quantity = Number(quantity) / 10 ** template.quantityDecimals;
  }
  return scan;
}

/** The catalog fields a scan needs; satisfied by `Doc<"products">`. */
export interface CatalogProduct {
  barcode: string;
  name: string;
  unitPriceCents: number;
  discount?: ProductDiscount;
  /** The promotion `discount` came from, if any (see promotions.ts). */
  promotionId?: string;
  globalDiscountApplies?: boolean;
}

/** Every barcode worth fetching to resolve `code`, plus its scale reading. */
export function scanLookup(
  code: string,
  templates: readonly ScaleTemplate[],
): { barcodes: string[]; scale?: ScaleScan } {
  const barcodes = lookupCandidates(code);
  const scale = parseScaleBarcode(code, templates);
  if (scale && !barcodes.includes(scale.catalogBarcode)) {
    barcodes.push(scale.catalogBarcode);
  }
  return { barcodes, scale };
}

/**
 * Picks the product behind a scan out of the fetched candidates: a literal
 * (or padded/stripped) match beats a scale reading, so a genuine EAN-13 that
 * happens to start with a scale header still sells as itself.
 */
export function resolveScan<P extends CatalogProduct>(
  code: string,
  templates: readonly ScaleTemplate[],
  found: readonly P[],
): { product: P; scale?: ScaleScan } | undefined {
  const byBarcode = new Map(found.map((product) => [product.barcode, product]));
  for (const candidate of lookupCandidates(code)) {
    const product = byBarcode.get(candidate);
    if (product) return { product };
  }
  const scale = parseScaleBarcode(code, templates);
  const product = scale && byBarcode.get(scale.catalogBarcode);
  return product ? { product, scale } : undefined;
}

/**
 * The ticket line for a resolved scan. An ordinary product is the line
 * itself. A scale label becomes a line keyed by the label's full code (two
 * identical labels merge, two different weights stay apart) whose price is
 * the label's amount, or the catalog price per kg × the label's quantity.
 * Only a percentage discount survives: a fixed sale price or an NxM promo
 * has no meaning for a price the scale already computed (and with it goes
 * the promotion it came from). repriceLines in cart.ts applies the same
 * rule when the promotions change under an open ticket.
 */
export function scannedLine<P extends CatalogProduct>(
  code: string,
  product: P,
  scale: ScaleScan | undefined,
): P & { productBarcode?: string } {
  if (!scale) return product;
  const { quantity, amountCents } = scale;
  const unitPriceCents =
    amountCents ??
    (quantity === undefined
      ? product.unitPriceCents
      : Math.round(product.unitPriceCents * quantity));
  if (!Number.isInteger(unitPriceCents) || unitPriceCents <= 0) {
    throw new Error(`La etiqueta ${code} no tiene un importe válido.`);
  }
  const name =
    quantity === undefined
      ? product.name
      : `${product.name} · ${formatQuantity(quantity, scale.template.quantityDecimals)}`;
  return {
    ...product,
    productBarcode: product.barcode,
    barcode: code,
    name,
    unitPriceCents,
    discount: product.discount?.kind === "percent" ? product.discount : undefined,
    promotionId:
      product.discount?.kind === "percent" ? product.promotionId : undefined,
  };
}

function formatQuantity(quantity: number, decimals: number): string {
  const unit = decimals > 0 ? "kg" : "u";
  return `${quantity.toLocaleString("es-AR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${unit}`;
}
