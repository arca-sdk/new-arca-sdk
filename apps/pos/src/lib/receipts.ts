import type { Doc } from "../../convex/_generated/dataModel";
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
  invoiceClassLabel,
  listLineTotalCents,
  receptorDocLabel,
} from "@arca-sdk/core/invoice";
import { formatVoucher } from "@arca-sdk/core/format";
import type { SettingsView } from "#/server/functions";

/**
 * A stored ticket as the screens list it, whether it came from `invoices`
 * or `sales`: the history page (one day) and the register's "Últimos
 * tickets" dialog (the latest few) show the same rows, so the mapping from
 * a Convex row to a row on screen lives here, once.
 */

export type InvoiceRow = Doc<"invoices">;
export type SaleRow = Doc<"sales">;
export type InvoiceItem = NonNullable<InvoiceRow["items"]>[number];

export interface Receipt {
  key: string;
  createdAt: number;
  title: string;
  voucher?: string;
  totalCents: number;
  status: InvoiceRow["status"] | "sale";
  cae?: string;
  caeExpiration?: string;
  receptor?: string;
  globalDiscountPercent?: number;
  items: InvoiceItem[];
  errors: { code: number; msg: string }[];
  /** Undefined when there is nothing to print (a rejected attempt). */
  buildTicket?: (width: PaperWidth) => Uint8Array;
}

/**
 * The issuer header a reprint carries: as configured now, not a snapshot
 * taken when the ticket was emitted. The fiscal fields (CUIT, point of
 * sale, CAE, amounts, items) do come from the stored row.
 */
export function businessInfo(settings: SettingsView): BusinessInfo {
  if (!settings.configured) return {};
  return {
    name: settings.businessName,
    address: settings.businessAddress,
    grossIncome: settings.grossIncome,
    activityStart: settings.activityStart,
    ivaCondition: settings.issuerIvaCondition,
  };
}

/** Rows recorded before discounts existed have no totalCents. */
export function itemTotalCents(item: InvoiceItem): number {
  return item.totalCents ?? listLineTotalCents(item);
}

function printableItems(items: InvoiceItem[]) {
  return items.map((item) => ({
    description: item.name,
    quantity: item.quantity,
    totalAmount: itemTotalCents(item) / 100,
  }));
}

export function invoiceReceipt(
  row: InvoiceRow,
  business: BusinessInfo,
): Receipt {
  const items = row.items ?? [];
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
          items: printableItems(items),
        }
      : undefined;
  return {
    key: row._id,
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
    errors: row.errors ?? [],
    buildTicket: printable
      ? (width) => buildFacturaTicket(printable, business, width)
      : undefined,
  };
}

export function saleReceipt(row: SaleRow, business: BusinessInfo): Receipt {
  const printable: PrintableSale = {
    createdAt: row.createdAt,
    amount: row.totalCents / 100,
    items: printableItems(row.items),
  };
  return {
    key: row._id,
    createdAt: row.createdAt,
    title: "Ticket sin factura",
    totalCents: row.totalCents,
    status: "sale",
    globalDiscountPercent: row.globalDiscountPercent,
    items: row.items,
    errors: [],
    buildTicket: (width) => buildSaleTicket(printable, business, width),
  };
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
