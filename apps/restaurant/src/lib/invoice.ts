/**
 * Invoice-class rules and IVA arithmetic shared by the Caja UI and the server.
 * Source: docs/arca-wsfev1-reference.md (WSFEv1 manual).
 */

import {
  divideHalfEven,
  finalLineTotalCents,
  type DiscountableLine,
} from "./discount.ts";

/** The issuer's condition before IVA, as stored in the ARCA config. */
export type IssuerIvaCondition = "monotributo" | "responsable_inscripto";

export type InvoiceClass = "A" | "B" | "C";

/** CbteTipo per invoice class (§3.1: 1 = Factura A, 6 = B, 11 = C). */
export const VOUCHER_TYPE_BY_CLASS: Record<InvoiceClass, number> = {
  A: 1,
  B: 6,
  C: 11,
};

export function invoiceClassLabel(voucherType: number): string {
  switch (voucherType) {
    case 1:
      return "Factura A";
    case 6:
      return "Factura B";
    case 11:
      return "Factura C";
    default:
      return `Comprobante ${voucherType}`;
  }
}

/**
 * A Monotributo issuer emits Factura C; a Responsable Inscripto (or sociedad)
 * emits B to final consumers and A — only on request — to identified
 * businesses. The first class is the default.
 */
export function availableInvoiceClasses(
  condition: IssuerIvaCondition,
): InvoiceClass[] {
  return condition === "monotributo" ? ["C"] : ["B", "A"];
}

/** CondicionIVAReceptorId values valid per class (§3.6). */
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

export function ivaRateLabel(id: number | undefined): string {
  const rate = IVA_RATES.find((r) => r.id === (id ?? DEFAULT_IVA_RATE_ID));
  return rate ? rate.label : "?";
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

export interface InvoiceAmounts {
  totalCents: number;
  /** ImpNeto. For C this is the whole subtotal; for A/B the derived net. */
  netCents: number;
  /** ImpIVA. Always 0 for C (§4.4). */
  ivaCents: number;
  /** AlicIva array for A/B; empty for C (the Iva array must not be sent, 1443). */
  buckets: IvaBucket[];
}

/**
 * Computes the FECAESolicitar amount fields for a ticket.
 *
 * Prices are gross (IVA included). Discounts — the product's own and the
 * whole-ticket percentage — reduce each line's gross *before* the net is
 * derived, because WSFE only accepts non-negative amounts (§4.1): a discount
 * can never travel as a negative line. For A/B the discounted gross is grouped
 * per rate and each bucket's net is gross / (1 + rate) with half-even
 * rounding; the IVA is the exact remainder, so ImpTotal = ImpNeto + ImpIVA
 * holds to the cent and each Importe differs from BaseImp × rate by at most
 * half a cent — inside the service's 0.01 tolerance (§6). For C there is no
 * IVA breakdown (§4.4).
 */
export function computeInvoiceAmounts(
  lines: readonly InvoiceLineAmounts[],
  invoiceClass: InvoiceClass,
  globalDiscountPercent?: number,
): InvoiceAmounts {
  const totalCents = lines.reduce(
    (sum, line) => sum + finalLineTotalCents(line, globalDiscountPercent),
    0,
  );

  if (invoiceClass === "C") {
    return { totalCents, netCents: totalCents, ivaCents: 0, buckets: [] };
  }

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
      const rate = IVA_RATES.find((r) => r.id === id);
      if (!rate) throw new Error(`Alícuota de IVA desconocida: ${id}`);
      const baseCents = divideHalfEven(
        grossCents * 10_000,
        10_000 + rate.basisPoints,
      );
      return { id, baseCents, importeCents: grossCents - baseCents };
    });

  const netCents = buckets.reduce((sum, b) => sum + b.baseCents, 0);
  const ivaCents = buckets.reduce((sum, b) => sum + b.importeCents, 0);
  return { totalCents, netCents, ivaCents, buckets };
}
