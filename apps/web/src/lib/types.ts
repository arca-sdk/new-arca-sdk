/** Client-safe view of an invoice row stored in Convex. */
export interface InvoiceRow {
  _id: string;
  _creationTime: number;
  createdAt: number;
  environment: "production" | "homologacion";
  cuit: number;
  pointOfSale: number;
  voucherType: number;
  voucherNumber: number;
  amount: number;
  currency: string;
  status: "approved" | "rejected";
  cae?: string;
  caeExpiration?: string;
  /** ImpNeto in pesos; only set for A/B (C has no IVA breakdown). */
  netAmount?: number;
  /** ImpIVA in pesos; only set for A/B. */
  ivaAmount?: number;
  /** DocTipo of the identified receptor; absent = 99 (sin identificar). */
  receptorDocTipo?: number;
  /** DocNro of the identified receptor; absent = 0. */
  receptorDocNro?: number;
  /** CondicionIVAReceptorId as sent to WSFE; absent = 5 (consumidor final). */
  receptorCondicionIVAId?: number;
  observations?: { code: number; msg: string }[];
  errors?: { code: number; msg: string }[];
  /** Notas de crédito: the invoice this row annuls (CbtesAsoc reference). */
  annulsId?: string;
}

/** Formats a voucher as "0001-00000042". */
export function formatVoucher(pointOfSale: number, voucherNumber: number) {
  return `${String(pointOfSale).padStart(4, "0")}-${String(voucherNumber).padStart(8, "0")}`;
}

/** Formats an amount in ARS with es-AR conventions. */
export function formatAmount(amount: number) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
  }).format(amount);
}

/** Formats a yyyymmdd string as dd/mm/yyyy. */
export function formatYyyymmdd(value: string) {
  if (!/^\d{8}$/.test(value)) return value;
  return `${value.slice(6, 8)}/${value.slice(4, 6)}/${value.slice(0, 4)}`;
}
