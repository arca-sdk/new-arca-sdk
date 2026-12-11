import type { InvoiceClass } from "@arca-sdk/core/invoice";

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
  /** Facturas issued for a ticket first recorded without one: that sale. */
  saleId?: string;
  /** Notas de crédito: the voucher of the invoice annulled, attached by the list queries. */
  annulled?: VoucherRef;
  /** Approved facturas: the approved nota de crédito annulling it, attached by the list queries. */
  annulledBy?: VoucherRef;
}

/** A voucher as a list names it (see VoucherRef in convex/invoices.ts). */
export interface VoucherRef {
  voucherType: number;
  pointOfSale: number;
  voucherNumber: number;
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
  /** The factura issued for it afterwards; the lists leave such sales out. */
  invoiceId?: string;
  /**
   * The factura this ticket is waiting on: its emission ended without
   * ARCA's answer (or is under way), and the retry repeats exactly it.
   */
  pendingInvoice?: {
    operationId: string;
    invoiceClass: InvoiceClass;
    receptorCuit?: string;
    receptorCondicionIVAId?: number;
    receptorDoc?: string;
  };
}
