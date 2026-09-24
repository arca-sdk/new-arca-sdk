import type { PaymentInfo } from "@arca-sdk/payments/lib/terminal-payment";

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
  /** How the customer paid, when an integrated terminal charged it. */
  payment?: PaymentInfo;
}

/** Client-safe view of a sale recorded without an ARCA invoice. */
export interface SaleRow {
  _id: string;
  _creationTime: number;
  createdAt: number;
  /** Final amount in integer ARS cents. */
  totalCents: number;
  /** Idempotency key of the createSale call; absent on older rows. */
  operationId?: string;
}
