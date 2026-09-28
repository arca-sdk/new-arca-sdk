import type { Doc } from "../../convex/_generated/dataModel";
import type { AnnulledRef } from "../../convex/invoices";
import type { ReturnedRef } from "../../convex/sales";
import {
  buildFacturaTicket,
  buildSaleTicket,
  type BusinessInfo,
  type PaperWidth,
  type PrintableGlobalDiscount,
  type PrintableInvoice,
  type PrintableItem,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  discountBreakdown,
  DOC_TIPO_OTRO,
  invoiceClassLabel,
  type InvoiceClass,
  isCreditNoteType,
  listLineTotalCents,
  receptorDocLabel,
  type DiscountBreakdown,
  type RecordedLine,
} from "@arca-sdk/core/invoice";
import { formatTimestamp, formatVoucher } from "@arca-sdk/core/format";

/**
 * A stored ticket as the screens list it, whether it came from `invoices`
 * or `sales`: the history page (one day) and the register's "Últimos
 * tickets" dialog (the latest few) show the same rows, so the mapping from
 * a Convex row to a row on screen lives here, once. Each table holds its
 * returns too — a nota de crédito is an invoice row, a devolución a sale
 * row — and the queries attach the ticket a return gives back.
 */

export type InvoiceRow = Doc<"invoices"> & { annulled?: AnnulledRef };
export type SaleRow = Doc<"sales"> & { returned?: ReturnedRef };
export type InvoiceItem = NonNullable<InvoiceRow["items"]>[number];

/**
 * What a row is: a factura (approved or rejected), a nota de crédito
 * against one, a ticket without invoice, or a devolución against one.
 */
export type ReceiptKind = "invoice" | "creditNote" | "sale" | "return";

export interface Receipt {
  key: string;
  kind: ReceiptKind;
  createdAt: number;
  title: string;
  voucher?: string;
  /** The money that changed hands: what was charged, or on a return what was refunded. */
  totalCents: number;
  status: InvoiceRow["status"] | "sale" | "pendingInvoice" | "return";
  cae?: string;
  caeExpiration?: string;
  receptor?: string;
  globalDiscountPercent?: number;
  items: InvoiceItem[];
  /**
   * How the lines got from list price to what they charged; undefined when
   * the ticket can't show it (see discountBreakdown), and then its lines
   * show only what they charged.
   */
  discounts?: DiscountBreakdown;
  errors: { code: number; msg: string }[];
  /**
   * Returns: the ticket given back, as printed and listed ("Factura C
   * 0001-00000007", or the date of a ticket without invoice); undefined
   * when the queries could not find it.
   */
  returnOf?: string;
  /** On a return, whether the units went back to stock. */
  restocked?: boolean;
  /**
   * Whether the cashier may give some of this ticket back: an approved
   * factura, or a ticket without invoice, with line detail. Whether
   * anything is left to give back is checked when the return dialog opens.
   */
  returnable: boolean;
  /**
   * Whether a factura may still be issued for this ticket: one recorded
   * without invoice. Whether it still admits it (no devoluciones) is checked
   * when the factura is asked for.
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

/**
 * The "Asociado" line of a nota de crédito and the name of the credited
 * factura on screen.
 */
export function annulledLabel(annulled: AnnulledRef): {
  label: string;
  voucher: string;
} {
  return {
    label: invoiceClassLabel(annulled.voucherType),
    voucher: formatVoucher(annulled.pointOfSale, annulled.voucherNumber),
  };
}

/** Rows recorded before discounts existed have no totalCents. */
export function itemTotalCents(item: InvoiceItem): number {
  return item.totalCents ?? listLineTotalCents(item);
}

type NamedLine = RecordedLine & { name: string };

interface PrintableLines {
  items: PrintableItem[];
  globalDiscount?: PrintableGlobalDiscount;
}

/**
 * The ticket lines as the thermal ticket prints them (amounts in pesos):
 * with their discounts when the stored rules account for what each line
 * charged (see discountBreakdown), else just what each line charged.
 */
export function printableLines(
  items: readonly NamedLine[],
  globalDiscountPercent: number | undefined,
): PrintableLines {
  return withDiscounts(items, discountBreakdown(items, globalDiscountPercent));
}

function withDiscounts(
  items: readonly NamedLine[],
  breakdown: DiscountBreakdown | undefined,
): PrintableLines {
  if (!breakdown) {
    return {
      items: items.map((item) => ({
        description: item.name,
        quantity: item.quantity,
        totalAmount: (item.totalCents ?? listLineTotalCents(item)) / 100,
      })),
    };
  }
  const global = breakdown.globalDiscount;
  return {
    items: items.map((item, index) => {
      const line = breakdown.lines[index]!;
      return {
        description: item.name,
        quantity: item.quantity,
        totalAmount: line.listCents / 100,
        discount:
          item.discount && line.discountCents > 0
            ? { rule: item.discount, amount: line.discountCents / 100 }
            : undefined,
        withoutGlobalDiscount:
          global && line.globalDiscountUnits < item.quantity,
      };
    }),
    globalDiscount: global && {
      percent: global.percent,
      base: global.baseCents / 100,
      amount: global.discountCents / 100,
    },
  };
}

/** An `invoices` row on screen: a factura, or a nota de crédito with its reference. */
export function invoiceReceipt(
  row: InvoiceRow,
  business: BusinessInfo,
): Receipt {
  const items = row.items ?? [];
  const creditNote = isCreditNoteType(row.voucherType);
  const annulled = row.annulled ? annulledLabel(row.annulled) : undefined;
  const discounts = discountBreakdown(items, row.globalDiscountPercent);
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
          ...withDiscounts(items, discounts),
          asociado: annulled,
        }
      : undefined;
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
    globalDiscountPercent: row.globalDiscountPercent,
    items,
    discounts,
    errors: row.errors ?? [],
    returnOf: annulled && `${annulled.label} ${annulled.voucher}`,
    restocked: creditNote ? (row.restocked ?? false) : undefined,
    // A factura recorded before line detail existed has nothing to give
    // back line by line; the (rare) full annulment of one is done from the
    // web app.
    returnable: !creditNote && row.status === "approved" && items.length > 0,
    invoiceable: false,
    buildTicket: printable
      ? (width) => buildFacturaTicket(printable, business, width)
      : undefined,
  };
}

/** A `sales` row on screen: a ticket without invoice, or a devolución of one. */
export function saleReceipt(row: SaleRow, business: BusinessInfo): Receipt {
  const isReturn = row.returnedSaleId !== undefined;
  const pending = isReturn ? undefined : row.pendingInvoice;
  const discounts = discountBreakdown(row.items, row.globalDiscountPercent);
  const printable: PrintableSale = {
    createdAt: row.createdAt,
    amount: row.totalCents / 100,
    ...withDiscounts(row.items, discounts),
    returnOf: isReturn && row.returned ? { createdAt: row.returned.createdAt } : undefined,
  };
  return {
    key: row._id,
    kind: isReturn ? "return" : "sale",
    createdAt: row.createdAt,
    title: isReturn ? "Devolución sin factura" : "Ticket sin factura",
    totalCents: row.totalCents,
    status: isReturn ? "return" : pending ? "pendingInvoice" : "sale",
    globalDiscountPercent: row.globalDiscountPercent,
    items: row.items,
    discounts,
    errors: [],
    returnOf: row.returned && `Ticket del ${formatTimestamp(row.returned.createdAt)}`,
    restocked: isReturn ? (row.restocked ?? false) : undefined,
    // A ticket waiting on its factura is settled first: a devolución now
    // would close it to the factura ARCA may already hold.
    returnable: !isReturn && !pending && row.items.length > 0,
    invoiceable: !isReturn && row.items.length > 0,
    pendingInvoice: pending && {
      invoiceClass: pending.invoiceClass,
      receptor: pending.receptorCuit ?? pending.receptorDoc,
    },
    buildTicket: (width) => buildSaleTicket(printable, business, width),
  };
}

/** Whether a receipt takes money out of the day (a nota de crédito, a devolución). */
export function isRefund(receipt: Pick<Receipt, "kind">): boolean {
  return receipt.kind === "creditNote" || receipt.kind === "return";
}

/**
 * What a list of receipts adds up to: facturas and tickets in, approved
 * notas de crédito and devoluciones out, each side counted. Rejected
 * attempts count for nothing.
 */
export function sumReceipts(receipts: readonly Receipt[]): {
  invoicedCents: number;
  salesCents: number;
  invoices: number;
  rejected: number;
  creditNotes: number;
  sales: number;
  returns: number;
} {
  const sums = {
    invoicedCents: 0,
    salesCents: 0,
    invoices: 0,
    rejected: 0,
    creditNotes: 0,
    sales: 0,
    returns: 0,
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
      case "return":
        sums.returns += 1;
        sums.salesCents -= receipt.totalCents;
        break;
    }
  }
  return sums;
}

/**
 * Both tables merged into one list, newest first. With `limit`, the top
 * `limit` of the merge: exact as long as each input holds at least its own
 * latest `limit` rows (what the recent queries return).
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
