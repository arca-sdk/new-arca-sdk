import {
  asociadoOf,
  buildFacturaTicket,
  buildSaleTicket,
  storedInvoicePrintable,
  type BusinessInfo,
  type PaperWidth,
  type PrintableInvoice,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  isCreditNoteType,
  receptorDocLabel,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import { formatVoucher } from "@arca-sdk/core/format";
import type { ReceiptKind, ReceiptStatus } from "@arca-sdk/reports/lib/receipts";
import type { InvoiceRow, SaleRow, VoucherRef } from "#/lib/types";
import type { CreateInvoiceResult, SettingsView } from "#/server/functions";

/**
 * A stored receipt as the screens list it, whether it came from `invoices`
 * or `sales`: the home page (the latest 20) and the history page (one day)
 * show the same rows, so the mapping from a Convex row to a row on screen
 * lives here, once.
 */

type Detail = { code: number; msg: string };

export interface Receipt {
  key: string;
  /** Never a devolución: the web app does not record them. */
  kind: Exclude<ReceiptKind, "return">;
  createdAt: number;
  title: string;
  voucher?: string;
  /** The money that changed hands: what was charged, or on a nota de crédito what it gave back. */
  totalCents: number;
  /** Never a devolución, as for `kind`. */
  status: Exclude<ReceiptStatus, "return">;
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
  /**
   * Whether a factura may still be issued for this receipt: a ticket
   * without invoice (the lists leave out the ones that got it).
   */
  invoiceable: boolean;
  /**
   * The factura this ticket is waiting on: its emission ended without
   * ARCA's answer, and the retry repeats exactly this class and receiver.
   */
  pendingInvoice?: { invoiceClass: InvoiceClass; receptor?: string };
  /** Undefined when there is nothing to print (a rejected attempt). */
  buildTicket?: (width: PaperWidth) => Uint8Array;
}

function voucherName(voucher: VoucherRef): string {
  const { label, voucher: number } = asociadoOf(voucher);
  return `${label} ${number}`;
}

/** An `invoices` row on screen: a factura, or a nota de crédito with the factura it annuls. */
export function invoiceReceipt(
  row: InvoiceRow,
  business: BusinessInfo,
): Receipt {
  const creditNote = isCreditNoteType(row.voucherType);
  const ticket = storedInvoicePrintable(row);
  const printable: PrintableInvoice | undefined = ticket && {
    ...ticket,
    asociado: row.annulled && asociadoOf(row.annulled),
  };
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
    invoiceable: false,
    buildTicket: printable
      ? (width) => buildFacturaTicket(printable, business, width)
      : undefined,
  };
}

/** A `sales` row on screen: a ticket without invoice, maybe waiting on its factura. */
export function saleReceipt(row: SaleRow, business: BusinessInfo): Receipt {
  const printable: PrintableSale = {
    createdAt: row.createdAt,
    amount: row.totalCents / 100,
  };
  const pending = row.pendingInvoice;
  return {
    key: row._id,
    kind: "sale",
    createdAt: row.createdAt,
    title: "Ticket sin factura",
    totalCents: row.totalCents,
    status: pending ? "pendingInvoice" : "sale",
    errors: [],
    observations: [],
    invoiceable: row.invoiceId === undefined,
    pendingInvoice: pending && {
      invoiceClass: pending.invoiceClass,
      receptor: pending.receptorCuit ?? pending.receptorDoc,
    },
    buildTicket: (width) => buildSaleTicket(printable, business, width),
  };
}

/**
 * The ticket of a factura or nota de crédito ARCA just authorized, from
 * its answer: the receiver exactly as it was sent to WSFE. Undefined while
 * there is nothing to print (no CAE, ARCA not configured).
 */
export function resultPrintable(
  result: CreateInvoiceResult,
  settings: SettingsView,
  extra: Pick<PrintableInvoice, "asociado"> = {},
): PrintableInvoice | undefined {
  if (!settings.configured || result.status !== "approved" || !result.cae) {
    return undefined;
  }
  return {
    createdAt: Date.now(),
    environment: settings.environment,
    cuit: settings.cuit,
    pointOfSale: settings.pointOfSale,
    voucherType: result.voucherType,
    voucherNumber: result.voucherNumber,
    amount: result.totalCents / 100,
    currency: "PES",
    cae: result.cae,
    caeExpiration: result.caeExpiration,
    docTipo: result.docTipo,
    docNro: result.docNro,
    receptorCondicionIVAId: result.condicionIVAId,
    netAmount: result.netAmount,
    ivaAmount: result.ivaAmount,
    ...extra,
  };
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
