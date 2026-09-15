/**
 * Invoice-class rules, discount arithmetic and IVA math shared by the
 * point-of-sale apps (browser UI and server functions).
 *
 * Browser-safe by design: this module backs the `@arca-sdk/core/invoice`
 * subpath export and must never import Node-only modules (node-forge,
 * xmldom, node builtins). Source: docs/arca-wsfev1-reference.md (WSFEv1
 * manual).
 */

import { normalizeCuit } from "./cuit";
import {
  formatCents,
  formatCuit,
  isValidNetContent,
  type NetContent,
} from "./format";
import type { FEDetRequest } from "./wsfe/types.generated";

/* -------------------------------------------------------------------------
 * Discounts. All money is integer ARS cents and every percentage is an
 * integer between 1 and 99, so a line can never be discounted down past zero
 * and the math stays exact (half-even rounding, ARCA's own criterion, §6).
 * ------------------------------------------------------------------------- */

/**
 * A product-level discount, stored on the catalog product:
 * - `percent`: a percentage off the line total (e.g. 20%).
 * - `price`: a lower sale price per unit (e.g. $129 → $99).
 * - `nForM`: "lleva N, paga M" — every full group of `buy` units charges only
 *   `pay` of them; leftover units pay full price. 2x1 is buy 2 / pay 1, 3x2 is
 *   buy 3 / pay 2, 3x1 is buy 3 / pay 1.
 * - `pack`: "N x $P" — every full group of `units` units is charged
 *   `packPriceCents` in total (a $10.000 item at 2 x $16.000 sells the pair
 *   for $16.000, i.e. $8.000 each); leftover units pay full price, like NxM.
 */
export type ProductDiscount =
  | { kind: "percent"; percent: number }
  | { kind: "price"; salePriceCents: number }
  | { kind: "nForM"; buy: number; pay: number }
  | { kind: "pack"; units: number; packPriceCents: number };

/** An NxM promo must charge fewer units than it hands over. */
export function isValidNForM(buy: number, pay: number): boolean {
  return (
    Number.isInteger(buy) &&
    Number.isInteger(pay) &&
    buy >= 2 &&
    pay >= 1 &&
    pay < buy
  );
}

/**
 * A pack promo must hand over at least two units for a whole number of cents,
 * and charge less for them than the list price does — otherwise it is not a
 * discount. Needs the list price, unlike {@link isValidNForM}.
 */
export function isValidPack(
  units: number,
  packPriceCents: number,
  unitPriceCents: number,
): boolean {
  return (
    Number.isInteger(units) &&
    units >= 2 &&
    Number.isInteger(packPriceCents) &&
    packPriceCents > 0 &&
    packPriceCents < units * unitPriceCents
  );
}

export interface DiscountableLine {
  unitPriceCents: number;
  quantity: number;
  discount?: ProductDiscount;
  /**
   * Whether a whole-ticket discount (e.g. for paying cash) also applies to
   * this line on top of its own discount. Absent → it applies; the catalog
   * opts a product out explicitly ("this one is already 2x1").
   */
  globalDiscountApplies?: boolean;
}

/** Whole-ticket and per-product percentages are integer 1–99. */
export function isValidDiscountPercent(percent: number): boolean {
  return Number.isInteger(percent) && percent >= 1 && percent <= 99;
}

/**
 * Validates a catalog discount against its product's list price, throwing the
 * user-facing reason when it is inconsistent. Shared by the Convex mutations
 * that store products and by the forms that edit them, so both sides reject
 * exactly the same input.
 */
export function assertValidProductDiscount(
  discount: ProductDiscount | undefined,
  unitPriceCents: number,
): void {
  if (!discount) return;
  switch (discount.kind) {
    case "percent":
      if (!isValidDiscountPercent(discount.percent)) {
        throw new Error(
          "El porcentaje de descuento debe ser un entero entre 1 y 99.",
        );
      }
      return;
    case "price":
      if (
        !Number.isInteger(discount.salePriceCents) ||
        discount.salePriceCents <= 0
      ) {
        throw new Error("El precio de oferta debe ser mayor a cero.");
      }
      if (discount.salePriceCents >= unitPriceCents) {
        throw new Error(
          "El precio de oferta debe ser menor al precio de lista.",
        );
      }
      return;
    case "nForM":
      if (!isValidNForM(discount.buy, discount.pay)) {
        throw new Error(
          "La promo NxM debe cobrar menos unidades de las que se llevan (ej. 2x1, 3x2).",
        );
      }
      return;
    case "pack":
      if (!Number.isInteger(discount.units) || discount.units < 2) {
        throw new Error("La promo por cantidad debe ser de al menos 2 unidades.");
      }
      if (
        !Number.isInteger(discount.packPriceCents) ||
        discount.packPriceCents <= 0
      ) {
        throw new Error("El precio del pack debe ser mayor a cero.");
      }
      if (discount.packPriceCents >= discount.units * unitPriceCents) {
        throw new Error(
          "El precio del pack debe ser menor a las unidades al precio de lista.",
        );
      }
      return;
  }
}

/**
 * Whether a stored discount still makes sense against `unitPriceCents`: the
 * same rules as {@link assertValidProductDiscount}, as a boolean. Used where
 * the list price changes underneath an existing discount (a catalog import)
 * to drop a promo that is no longer one, e.g. a 2 x $16.000 pack after the
 * unit price fell to $7.000.
 */
export function isValidProductDiscount(
  discount: ProductDiscount | undefined,
  unitPriceCents: number,
): boolean {
  try {
    assertValidProductDiscount(discount, unitPriceCents);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rounds n/d to the nearest integer, ties to even — the service's own
 * criterion (§6, "Round Half Even"). Exact integer arithmetic, no floats.
 */
export function divideHalfEven(n: number, d: number): number {
  const q = Math.floor(n / d);
  const r = n - q * d;
  if (2 * r > d) return q + 1;
  if (2 * r < d) return q;
  return q % 2 === 0 ? q : q + 1;
}

/** List total before any discount. */
export function listLineTotalCents(line: DiscountableLine): number {
  return line.unitPriceCents * line.quantity;
}

/** Line total after the product's own discount, before any global discount. */
export function discountedLineTotalCents(line: DiscountableLine): number {
  const list = listLineTotalCents(line);
  const discount = line.discount;
  if (!discount) return list;
  switch (discount.kind) {
    case "percent":
      return list - divideHalfEven(list * discount.percent, 100);
    case "price":
      return discount.salePriceCents * line.quantity;
    case "nForM": {
      const groups = Math.floor(line.quantity / discount.buy);
      const chargedUnits =
        groups * discount.pay + (line.quantity % discount.buy);
      return line.unitPriceCents * chargedUnits;
    }
    case "pack": {
      const packs = Math.floor(line.quantity / discount.units);
      const leftover = line.quantity % discount.units;
      return packs * discount.packPriceCents + leftover * line.unitPriceCents;
    }
  }
}

/**
 * The whole-ticket discount taken off this line: a percentage of the already
 * product-discounted total, or zero when the line opted out. Computed per line
 * (not on the cart sum) so lines with different IVA rates keep exact buckets.
 */
export function globalDiscountLineCents(
  line: DiscountableLine,
  globalDiscountPercent: number | undefined,
): number {
  if (globalDiscountPercent === undefined) return 0;
  if (line.globalDiscountApplies === false) return 0;
  return divideHalfEven(
    discountedLineTotalCents(line) * globalDiscountPercent,
    100,
  );
}

/** What the customer pays for the line after both discounts. */
export function finalLineTotalCents(
  line: DiscountableLine,
  globalDiscountPercent: number | undefined,
): number {
  return (
    discountedLineTotalCents(line) -
    globalDiscountLineCents(line, globalDiscountPercent)
  );
}

export interface CartTotals {
  /** Sum of list prices, before any discount. */
  listCents: number;
  productDiscountCents: number;
  globalDiscountCents: number;
  /** What the customer pays: list − product discounts − global discount. */
  totalCents: number;
}

export function cartTotals(
  lines: readonly DiscountableLine[],
  globalDiscountPercent?: number,
): CartTotals {
  let listCents = 0;
  let productDiscountCents = 0;
  let globalDiscountCents = 0;
  for (const line of lines) {
    const list = listLineTotalCents(line);
    const discounted = discountedLineTotalCents(line);
    listCents += list;
    productDiscountCents += list - discounted;
    globalDiscountCents += globalDiscountLineCents(line, globalDiscountPercent);
  }
  return {
    listCents,
    productDiscountCents,
    globalDiscountCents,
    totalCents: listCents - productDiscountCents - globalDiscountCents,
  };
}

/**
 * Short badge text for a discount: "-20%", "Oferta $ 99,00", "2x1", "3x2",
 * "2 x $ 16.000,00".
 */
export function discountLabel(discount: ProductDiscount): string {
  switch (discount.kind) {
    case "percent":
      return `-${discount.percent}%`;
    case "price":
      return `Oferta ${formatCents(discount.salePriceCents)}`;
    case "nForM":
      return `${discount.buy}x${discount.pay}`;
    case "pack":
      return `${discount.units} x ${formatCents(discount.packPriceCents)}`;
  }
}

/* -------------------------------------------------------------------------
 * Invoice classes and IVA arithmetic.
 * ------------------------------------------------------------------------- */

/** The issuer's condition before IVA, as stored in the ARCA config. */
export type IssuerIvaCondition = "monotributo" | "responsable_inscripto";

/**
 * "ALEY" is Factura A con leyenda "Operación sujeta a retención" (RG 5477):
 * its own CbteTipo family (51/52/53/54, the ids the retired Factura M used),
 * with class-A receiver rules and the leyenda printed on the voucher.
 */
export type InvoiceClass = "A" | "ALEY" | "B" | "C";

/** CbteTipo per invoice class (§3.1: 1 = Factura A, 51 = A con leyenda, 6 = B, 11 = C). */
export const VOUCHER_TYPE_BY_CLASS: Record<InvoiceClass, number> = {
  A: 1,
  ALEY: 51,
  B: 6,
  C: 11,
};

/** True for the class-A family (plain A and A con leyenda), which shares receiver rules. */
export function isFacturaAFamily(
  invoiceClass: InvoiceClass,
): invoiceClass is "A" | "ALEY" {
  return invoiceClass === "A" || invoiceClass === "ALEY";
}

/**
 * Nota de crédito CbteTipo per class (§3.1: 3 = NC A, 53 = NC A con leyenda,
 * 8 = NC B, 13 = NC C). The NC must stay in its original's class chain
 * (obs 806: 3 → asoc 1, 53 → asoc 51, 8 → 6, 13 → 11).
 */
export const CREDIT_NOTE_TYPE_BY_CLASS: Record<InvoiceClass, number> = {
  A: 3,
  ALEY: 53,
  B: 8,
  C: 13,
};

/** Inverse of {@link VOUCHER_TYPE_BY_CLASS}; an NC keeps its original's class. */
export const INVOICE_CLASS_BY_VOUCHER_TYPE: Record<number, InvoiceClass> = {
  1: "A",
  6: "B",
  11: "C",
  51: "ALEY",
};

const VOUCHER_LABELS: Record<number, string> = {
  1: "Factura A",
  2: "Nota de Débito A",
  3: "Nota de Crédito A",
  6: "Factura B",
  7: "Nota de Débito B",
  8: "Nota de Crédito B",
  11: "Factura C",
  12: "Nota de Débito C",
  13: "Nota de Crédito C",
  51: "Factura A (Operación sujeta a retención)",
  52: "Nota de Débito A (Operación sujeta a retención)",
  53: "Nota de Crédito A (Operación sujeta a retención)",
};

export function invoiceClassLabel(voucherType: number): string {
  return VOUCHER_LABELS[voucherType] ?? `Comprobante ${voucherType}`;
}

/**
 * A Monotributo issuer emits Factura C; a Responsable Inscripto (or sociedad)
 * emits B to final consumers and, to identified businesses, either A or —
 * when ARCA granted only the RG 5477 retention regime — A con leyenda.
 * The first class is the default.
 */
export function availableInvoiceClasses(
  condition: IssuerIvaCondition,
  facturaALeyenda = false,
): InvoiceClass[] {
  if (condition === "monotributo") return ["C"];
  return facturaALeyenda ? ["B", "ALEY"] : ["B", "A"];
}

/** CondicionIVAReceptorId values valid per class (§3.6; covers ClaseCmp A and ALEY). */
export const RECEPTOR_CONDITIONS_A = [
  { id: 1, label: "IVA Responsable Inscripto" },
  { id: 6, label: "Responsable Monotributo" },
  { id: 13, label: "Monotributista Social" },
  { id: 16, label: "Monotributo Trabajador Independiente Promovido" },
] as const;

/** 5 = Consumidor Final, the POS default for B and C tickets. */
export const CONSUMIDOR_FINAL = 5;

/**
 * IVA rates by AlicIva Id (§3.4), in basis points of the *net* amount
 * (21% = 2100). Catalog prices are final (IVA included); the net is derived.
 */
export const IVA_RATES: { id: number; basisPoints: number; label: string }[] = [
  { id: 5, basisPoints: 2100, label: "21%" },
  { id: 4, basisPoints: 1050, label: "10,5%" },
  { id: 6, basisPoints: 2700, label: "27%" },
  { id: 8, basisPoints: 500, label: "5%" },
  { id: 9, basisPoints: 250, label: "2,5%" },
  { id: 3, basisPoints: 0, label: "0%" },
];

/** Standard rate (21%), used when a product has no explicit rate. */
export const DEFAULT_IVA_RATE_ID = 5;

/** Whether `id` is an AlicIva id the apps understand (§3.4). */
export function isValidIvaRateId(id: number): boolean {
  return IVA_RATES.some((rate) => rate.id === id);
}

export function ivaRateLabel(id: number | undefined): string {
  const rate = IVA_RATES.find((r) => r.id === (id ?? DEFAULT_IVA_RATE_ID));
  return rate ? rate.label : "?";
}

/**
 * Unit price scaled to the reference unit of the pack's net content, half-
 * even to the cent: $50 for 500 g → $100/kg, $450 for 2250 ml → $200/L,
 * $1200 for 12 u → $100/u. Shelf labels show it so shoppers can compare pack
 * sizes; it never enters an invoice.
 */
export function pricePerReferenceUnitCents(
  unitPriceCents: number,
  content: NetContent,
): number {
  if (!isValidNetContent(content)) {
    throw new Error("El contenido debe ser una cantidad entera mayor a cero.");
  }
  const perReference = content.unit === "u" ? 1 : 1000;
  return divideHalfEven(unitPriceCents * perReference, content.quantity);
}

/**
 * The net (IVA-excluded) part of a gross amount: gross / (1 + rate), rounded
 * half-even like the service (§6). This is the one place the apps derive a
 * net from a final price, so a label's "sin IVA" and an invoice's BaseImp
 * always agree to the cent.
 */
export function netFromGrossCents(
  grossCents: number,
  ivaRateId: number | undefined,
): number {
  const id = ivaRateId ?? DEFAULT_IVA_RATE_ID;
  const rate = IVA_RATES.find((r) => r.id === id);
  if (!rate) throw new Error(`Alícuota de IVA desconocida: ${id}`);
  return divideHalfEven(grossCents * 10_000, 10_000 + rate.basisPoints);
}

export interface InvoiceLineAmounts extends DiscountableLine {
  /** AlicIva Id; defaults to {@link DEFAULT_IVA_RATE_ID}. */
  ivaRateId?: number;
}

/** One AlicIva entry, in cents (§2.1: totalize per alícuota, ids must not repeat). */
export interface IvaBucket {
  id: number;
  baseCents: number;
  importeCents: number;
}

/**
 * The IVA breakdown of a ticket, the same for every class: A/B send it to
 * WSFE as ImpNeto/ImpIVA/AlicIva, and every class prints it as the IVA
 * discriminated on the voucher. See {@link fecaeAmountFields} for what
 * actually travels to the service per class.
 */
export interface InvoiceAmounts {
  totalCents: number;
  /** The IVA-excluded net, derived from the gross total. */
  netCents: number;
  /** The IVA contained in the total (total − net). */
  ivaCents: number;
  /** One entry per rate (§2.1: totalize per alícuota, ids must not repeat). */
  buckets: IvaBucket[];
}

/**
 * Computes the amounts of a ticket: its total and its IVA breakdown.
 *
 * Prices are gross (IVA included). Discounts — the product's own and the
 * whole-ticket percentage — reduce each line's gross *before* the net is
 * derived, because WSFE only accepts non-negative amounts (§4.1): a discount
 * can never travel as a negative line. The discounted gross is grouped per
 * rate and each bucket's net is gross / (1 + rate) with half-even rounding;
 * the IVA is the exact remainder, so total = net + IVA holds to the cent and
 * each Importe differs from BaseImp × rate by at most half a cent — inside
 * the service's 0.01 tolerance (§6).
 *
 * The breakdown is computed for every class, Factura C included: a
 * Monotributista's voucher discriminates the IVA contained in its prices just
 * like A/B do. The class only decides what is sent to WSFE
 * ({@link fecaeAmountFields}).
 */
export function computeInvoiceAmounts(
  lines: readonly InvoiceLineAmounts[],
  globalDiscountPercent?: number,
): InvoiceAmounts {
  const totalCents = lines.reduce(
    (sum, line) => sum + finalLineTotalCents(line, globalDiscountPercent),
    0,
  );

  const grossByRate = new Map<number, number>();
  for (const line of lines) {
    const id = line.ivaRateId ?? DEFAULT_IVA_RATE_ID;
    grossByRate.set(
      id,
      (grossByRate.get(id) ?? 0) +
        finalLineTotalCents(line, globalDiscountPercent),
    );
  }

  const buckets: IvaBucket[] = [...grossByRate.entries()]
    // A fully discounted rate contributes nothing, and BaseImp must be > 0.
    .filter(([, grossCents]) => grossCents > 0)
    .map(([id, grossCents]) => {
      const baseCents = netFromGrossCents(grossCents, id);
      return { id, baseCents, importeCents: grossCents - baseCents };
    });

  const netCents = buckets.reduce((sum, b) => sum + b.baseCents, 0);
  const ivaCents = buckets.reduce((sum, b) => sum + b.importeCents, 0);
  return { totalCents, netCents, ivaCents, buckets };
}

/** The amount fields of a FECAEDetRequest (ImpTotal … ImpIVA plus the Iva array). */
export type FecaeAmountFields = Pick<
  FEDetRequest,
  "ImpTotal" | "ImpTotConc" | "ImpNeto" | "ImpOpEx" | "ImpTrib" | "ImpIVA" | "Iva"
>;

/**
 * Maps a ticket's amounts to the FECAESolicitar fields the class allows.
 *
 * A/B send the breakdown: ImpNeto/ImpIVA plus one AlicIva per rate. C must
 * send the whole total as ImpNeto with ImpIVA = 0 and no Iva array (§4.4,
 * rules 1438/1443) — the service rejects any IVA on a class-C voucher — so
 * its breakdown only lives on the printed ticket and in the history.
 * ImpTotConc, ImpOpEx and ImpTrib are always 0: the apps sell taxed goods only.
 */
export function fecaeAmountFields(
  amounts: InvoiceAmounts,
  invoiceClass: InvoiceClass,
): FecaeAmountFields {
  const fields: FecaeAmountFields = {
    ImpTotal: amounts.totalCents / 100,
    ImpTotConc: 0,
    ImpNeto: amounts.netCents / 100,
    ImpOpEx: 0,
    ImpTrib: 0,
    ImpIVA: amounts.ivaCents / 100,
  };
  if (invoiceClass === "C") {
    return { ...fields, ImpNeto: amounts.totalCents / 100, ImpIVA: 0 };
  }
  if (amounts.buckets.length > 0) {
    fields.Iva = {
      AlicIva: amounts.buckets.map((bucket) => ({
        Id: bucket.id,
        BaseImp: bucket.baseCents / 100,
        Importe: bucket.importeCents / 100,
      })),
    };
  }
  return fields;
}

/**
 * WSFE error 10000 groups the issuer validations (CUIT registered and active,
 * IVA condition, fiscal domicile, class-A authorization…); the message tells
 * them apart.
 */
export const ISSUER_VALIDATION_ERROR_CODE = 10000;

/** The 10000 variant that talks about (not) being authorized for class A. */
const CLASS_A_AUTHORIZATION_MESSAGE = /clase\s*a\b|autoriz|habilit/i;

/**
 * ARCA rejects with error 10000 when the CUIT is not yet authorized to emit
 * class-A vouchers (RG 1575: the issuer must file form F.856 / F.855 through
 * the "Regímenes de Facturación y Registración" portal service). It is a
 * purely administrative problem, so the apps explain it instead of leaving
 * the raw error alone. Returns the explanation when a class-A-family request
 * came back with a 10000 whose message is about class-A authorization, and
 * `undefined` for any other rejection — including the other issuer failures
 * that share code 10000.
 */
export function classAAuthorizationHint(
  invoiceClass: InvoiceClass | null | undefined,
  errors: readonly { code: number; msg?: string | undefined }[],
): string | undefined {
  if (!invoiceClass || !isFacturaAFamily(invoiceClass)) return undefined;
  const isClassAAuthorization = errors.some(
    (error) =>
      error.code === ISSUER_VALIDATION_ERROR_CODE &&
      CLASS_A_AUTHORIZATION_MESSAGE.test(error.msg ?? ""),
  );
  if (!isClassAAuthorization) return undefined;
  return "Tu CUIT todavía no está autorizado a emitir comprobantes clase A. La autorización se tramita en el servicio 'Regímenes de Facturación y Registración (REAR/RECE/RFI)' del portal de ARCA (formulario F.856 para personas jurídicas). Mientras tanto podés emitir Factura B.";
}

/* -------------------------------------------------------------------------
 * Receptor resolution.
 * ------------------------------------------------------------------------- */

/** DocTipo 99 = "Sin identificar" (consumidor final without a document). */
export const DOC_TIPO_OTRO = 99;
/** DocTipo 80 = CUIT (docs §3.3). */
export const DOC_TIPO_CUIT = 80;
/** DocTipo 96 = DNI (docs §3.3). */
export const DOC_TIPO_DNI = 96;

/**
 * The receiver's document as shown to people ("CUIT 20-12345678-9",
 * "DNI 12345678"), or undefined for an unidentified consumidor final —
 * the same line on the printed ticket and in the history.
 */
export function receptorDocLabel(
  docTipo: number | undefined,
  docNro: number | undefined,
): string | undefined {
  if (!docNro) return undefined;
  switch (docTipo) {
    case DOC_TIPO_CUIT:
      return `CUIT ${formatCuit(docNro)}`;
    case DOC_TIPO_DNI:
      return `DNI ${docNro}`;
    default:
      return `Doc. ${docNro}`;
  }
}

/** The class-dependent receiver fields of a create-invoice request. */
export interface ReceptorInput {
  invoiceClass: InvoiceClass;
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit?: string | undefined;
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId?: number | undefined;
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc?: string | undefined;
}

export interface Receptor {
  docTipo: number;
  docNro: number;
  condicionIVAId: number;
}

/**
 * Resolves the receiver per class (docs §4.3): the A family (A/ALEY) requires
 * an identified CUIT (DocTipo 80, valid range, not the issuer) with an
 * A-compatible IVA condition; B defaults to consumidor final but accepts a
 * DNI/CUIT; C stays consumidor final sin identificar.
 */
export function resolveReceptor(
  data: ReceptorInput,
  issuerCuit: number,
): Receptor {
  if (isFacturaAFamily(data.invoiceClass)) {
    if (!data.receptorCuit) {
      throw new Error("La Factura A requiere el CUIT del receptor.");
    }
    const docNro = normalizeCuit(data.receptorCuit);
    if (docNro < 20_000_000_000 || docNro > 60_000_000_000) {
      throw new Error("El CUIT del receptor está fuera del rango válido.");
    }
    if (docNro === issuerCuit) {
      throw new Error("El receptor no puede ser el mismo emisor.");
    }
    const condicionIVAId = data.receptorCondicionIVAId ?? 1;
    if (!RECEPTOR_CONDITIONS_A.some((c) => c.id === condicionIVAId)) {
      throw new Error(
        "Condición de IVA del receptor inválida para Factura A.",
      );
    }
    return { docTipo: DOC_TIPO_CUIT, docNro, condicionIVAId };
  }

  if (data.invoiceClass === "B" && data.receptorDoc) {
    const digits = data.receptorDoc.replaceAll(/\D/g, "");
    if (digits.length === 11) {
      return {
        docTipo: DOC_TIPO_CUIT,
        docNro: normalizeCuit(digits),
        condicionIVAId: CONSUMIDOR_FINAL,
      };
    }
    if (digits.length >= 6 && digits.length <= 9) {
      return {
        docTipo: DOC_TIPO_DNI,
        docNro: Number(digits),
        condicionIVAId: CONSUMIDOR_FINAL,
      };
    }
    throw new Error(
      "Documento del receptor inválido: se espera un DNI (6 a 9 dígitos) o un CUIT (11 dígitos).",
    );
  }

  return {
    docTipo: DOC_TIPO_OTRO,
    docNro: 0,
    condicionIVAId: CONSUMIDOR_FINAL,
  };
}
