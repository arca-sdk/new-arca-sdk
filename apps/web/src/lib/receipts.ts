import {
  buildFacturaTicket,
  buildSaleTicket,
  type BusinessInfo,
  type PaperWidth,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  DOC_TIPO_OTRO,
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  isCreditNoteType,
  receptorDocLabel,
} from "@arca-sdk/core/invoice";
import { formatVoucher } from "@arca-sdk/core/format";
import type { InvoiceRow, SaleRow, VoucherRef } from "#/lib/types";

/**
 * A stored receipt as the screens list it, whether it came from `invoices`
 * or `sales`: the home page (the latest 20) and the history page (one day)
 * show the same rows, so the mapping from a Convex row to a row on screen
 * lives here, once.
 */

/** What a row is: a factura (approved or rejected), a nota de crédito against one, or a ticket without invoice. */
export type ReceiptKind = "invoice" | "creditNote" | "sale";

type Detail = { code: number; msg: string };

export interface Receipt {
  key: string;
  kind: ReceiptKind;
  createdAt: number;
  title: string;
  voucher?: string;
  /** The money that changed hands: what was charged, or on a nota de crédito what it gave back. */
  totalCents: number;
  status: InvoiceRow["status"] | "sale";
  cae?: string;
  caeExpiration?: string;
  receptor?: string;
  errors: Detail[];
  observations: Detail[];
  /** Notas de crédito: the factura annulled ("Factura C 0001-00000007"). */
  annuls?: string;
  /** Facturas: the nota de crédito that annulled it. */
  annulledBy?: string;
  /**
   * The factura row while a nota de crédito may still annul it: approved, of
   * a class the app emits, and not annulled yet. The server checks again
   * when the nota is asked for.
   */
  annullable?: InvoiceRow;
  /** Undefined when there is nothing to print (a rejected attempt). */
  buildTicket?: (width: PaperWidth) => Uint8Array;
}

/** The "Asociado" line of a nota de crédito, and how the lists name a voucher. */
export function asociadoRef(voucher: VoucherRef): {
  label: string;
  voucher: string;
} {
  return {
    label: invoiceClassLabel(voucher.voucherType),
    voucher: formatVoucher(voucher.pointOfSale, voucher.voucherNumber),
  };
}

function voucherName(voucher: VoucherRef): string {
  const { label, voucher: number } = asociadoRef(voucher);
  return `${label} ${number}`;
}

/** An `invoices` row on screen: a factura, or a nota de crédito with the factura it annuls. */
export function invoiceReceipt(
  row: InvoiceRow,
  business: BusinessInfo,
): Receipt {
  const creditNote = isCreditNoteType(row.voucherType);
  const printable: PrintableInvoice | undefined =
    row.status === "approved" && row.cae
      ? {
          createdAt: row.createdAt,
          environment: row.environment,
          cuit: row.cuit,
          pointOfSale: row.pointOfSale,
          voucherType: row.voucherType,
          voucherNumber: row.voucherNumber,
          amount: row.amount,
          currency: row.currency,
          cae: row.cae,
          caeExpiration: row.caeExpiration,
          // Rows recorded before receptor support default to sin identificar.
          docTipo: row.receptorDocTipo ?? DOC_TIPO_OTRO,
          docNro: row.receptorDocNro ?? 0,
          receptorCondicionIVAId: row.receptorCondicionIVAId,
          netAmount: row.netAmount,
          ivaAmount: row.ivaAmount,
          asociado: row.annulled && asociadoRef(row.annulled),
        }
      : undefined;
  const annullable =
    row.status === "approved" &&
    row.voucherType in INVOICE_CLASS_BY_VOUCHER_TYPE &&
    !row.annulledBy;
  return {
    key: row._id,
    kind: creditNote ? "creditNote" : "invoice",
    createdAt: row.createdAt,
    title: invoiceClassLabel(row.voucherType),
    voucher: formatVoucher(row.pointOfSale, row.voucherNumber),
    totalCents: Math.round(row.amount * 100),
    status: row.status,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    receptor: receptorDocLabel(row.receptorDocTipo, row.receptorDocNro),
    errors: row.errors ?? [],
    observations: row.observations ?? [],
    annuls: row.annulled && voucherName(row.annulled),
    annulledBy: row.annulledBy && voucherName(row.annulledBy),
    annullable: annullable ? row : undefined,
    buildTicket: printable
      ? (width) => buildFacturaTicket(printable, business, width)
      : undefined,
  };
}

/** A `sales` row on screen: a ticket without invoice. */
export function saleReceipt(row: SaleRow, business: BusinessInfo): Receipt {
  const printable: PrintableSale = {
    createdAt: row.createdAt,
    amount: row.totalCents / 100,
  };
  return {
    key: row._id,
    kind: "sale",
    createdAt: row.createdAt,
    title: "Ticket sin factura",
    totalCents: row.totalCents,
    status: "sale",
    errors: [],
    observations: [],
    buildTicket: (width) => buildSaleTicket(printable, business, width),
  };
}

/** Whether a receipt takes money out of the day (a nota de crédito). */
export function isRefund(receipt: Pick<Receipt, "kind">): boolean {
  return receipt.kind === "creditNote";
}

/**
 * What a list of receipts adds up to: facturas and tickets in, approved
 * notas de crédito out, each counted. Rejected attempts count for nothing.
 */
export function sumReceipts(receipts: readonly Receipt[]): {
  invoicedCents: number;
  salesCents: number;
  invoices: number;
  rejected: number;
  creditNotes: number;
  sales: number;
} {
  const sums = {
    invoicedCents: 0,
    salesCents: 0,
    invoices: 0,
    rejected: 0,
    creditNotes: 0,
    sales: 0,
  };
  for (const receipt of receipts) {
    switch (receipt.kind) {
      case "invoice":
        if (receipt.status === "approved") {
          sums.invoices += 1;
          sums.invoicedCents += receipt.totalCents;
        } else {
          sums.rejected += 1;
        }
        break;
      case "creditNote":
        if (receipt.status === "approved") {
          sums.creditNotes += 1;
          sums.invoicedCents -= receipt.totalCents;
        } else {
          sums.rejected += 1;
        }
        break;
      case "sale":
        sums.sales += 1;
        sums.salesCents += receipt.totalCents;
        break;
    }
  }
  return sums;
}

/**
 * Both tables merged into one list, newest first. With `limit`, the top
 * `limit` of the merge: exact as long as each input holds at least its own
 * latest `limit` rows (what the home page's queries return).
 */
export function mergeReceipts(
  invoices: readonly InvoiceRow[],
  sales: readonly SaleRow[],
  business: BusinessInfo,
  limit?: number,
): Receipt[] {
  const merged = [
    ...invoices.map((row) => invoiceReceipt(row, business)),
    ...sales.map((row) => saleReceipt(row, business)),
  ].sort((a, b) => b.createdAt - a.createdAt);
  return limit === undefined ? merged : merged.slice(0, limit);
}
