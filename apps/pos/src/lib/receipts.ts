import type { Doc } from "../../convex/_generated/dataModel";
import type { AnnulledRef } from "../../convex/invoices";
import type { ReturnedRef } from "../../convex/sales";
import {
  asociadoOf,
  buildFacturaTicket,
  buildSaleTicket,
  storedInvoicePrintable,
  type BusinessInfo,
  type PaperWidth,
  type PrintableGlobalDiscount,
  type PrintableInvoice,
  type PrintableItem,
  type PrintableSale,
} from "@arca-sdk/print/lib/receipt";
import {
  availableInvoiceClasses,
  discountBreakdown,
  invoiceClassLabel,
  type InvoiceClass,
  isCreditNoteType,
  listLineTotalCents,
  receptorDocLabel,
  type DiscountBreakdown,
  type RecordedLine,
} from "@arca-sdk/core/invoice";
import { productSalesKey } from "@arca-sdk/core/analytics";
import {
  formatIsoDate,
  formatTimestamp,
  formatVoucher,
} from "@arca-sdk/core/format";
import { createSearchIndex, normalizeSearchText } from "@arca-sdk/core/search";
import type { ReceiptKind, ReceiptStatus } from "@arca-sdk/reports/lib/receipts";
import {
  lookupCandidates,
  parseScaleBarcode,
  type ScaleTemplate,
} from "./barcodes.ts";
import { ticketLookupCode } from "./ticket-code.ts";
import type { SettingsView } from "#/server/functions";

/** Issuer details for invoicing tickets and printing fiscal receipts. */
export interface Issuer {
  environment: "production" | "homologacion";
  cuit: number;
  /** The factura classes the issuer may emit (see availableInvoiceClasses). */
  invoiceClasses: InvoiceClass[];
}

export function issuerFromSettings(settings: SettingsView): Issuer | undefined {
  if (!settings.configured) return undefined;
  return {
    environment: settings.environment,
    cuit: settings.cuit,
    invoiceClasses: availableInvoiceClasses(
      settings.issuerIvaCondition,
      settings.facturaALeyenda,
    ),
  };
}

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

export interface Receipt {
  key: string;
  kind: ReceiptKind;
  createdAt: number;
  title: string;
  voucher?: string;
  /** The money that changed hands: what was charged, or on a return what was refunded. */
  totalCents: number;
  status: ReceiptStatus;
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
  const annulled = row.annulled ? asociadoOf(row.annulled) : undefined;
  const discounts = discountBreakdown(items, row.globalDiscountPercent);
  const ticket = storedInvoicePrintable(row);
  const printable: PrintableInvoice | undefined = ticket && {
    ...ticket,
    ...withDiscounts(items, discounts),
    asociado: annulled,
    periodoAsociado: row.periodoAsoc,
    // A factura can be given back; a nota de crédito cannot.
    lookupCode: creditNote ? undefined : ticketLookupCode("invoice", row.createdAt),
  };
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
    returnOf: annulled
      ? `${annulled.label} ${annulled.voucher}`
      : row.periodoAsoc &&
        `Sin comprobante (período ${formatIsoDate(row.periodoAsoc.from)} al ${formatIsoDate(row.periodoAsoc.to)})`,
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

/** A `sales` row on screen: a ticket without invoice, or a devolución of one (or of none). */
export function saleReceipt(row: SaleRow, business: BusinessInfo): Receipt {
  const isReturn =
    row.returnedSaleId !== undefined || row.returnWithoutTicket === true;
  const pending = isReturn ? undefined : row.pendingInvoice;
  const discounts = discountBreakdown(row.items, row.globalDiscountPercent);
  const printable: PrintableSale = {
    createdAt: row.createdAt,
    amount: row.totalCents / 100,
    ...withDiscounts(row.items, discounts),
    returnOf: isReturn ? { createdAt: row.returned?.createdAt } : undefined,
    lookupCode: isReturn ? undefined : ticketLookupCode("sale", row.createdAt),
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
    returnOf: row.returnWithoutTicket
      ? "Sin comprobante"
      : row.returned && `Ticket del ${formatTimestamp(row.returned.createdAt)}`,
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

/** A receipt the product filter kept, with the lines that matched. */
export interface ProductMatch {
  receipt: Receipt;
  /** Indices into `receipt.items` of the product's lines. */
  lines: number[];
}

/**
 * The receipts with a line of the product `query` names, in their order,
 * for the Comprobantes filter. Lines are grouped the way the reports count
 * them (see productSalesKey), by the catalog article.
 *
 * A query that is a product's code means that product only (see
 * productsByCode). Anything else goes through the register's typo-tolerant
 * search over the names on these receipts, without matching the start of a
 * code: a code missing from the day must not match a longer one that
 * happens to start with it.
 */
export function receiptsWithProduct(
  receipts: readonly Receipt[],
  query: string,
  templates: readonly ScaleTemplate[] = [],
): ProductMatch[] {
  const entries = productEntries(receipts.flatMap((receipt) => receipt.items));
  let hits = productsByCode(entries, query.trim(), templates);
  if (hits.length === 0) {
    hits = createSearchIndex(entries, {
      text: (entry) => [...entry.names],
      code: (entry) => entry.code,
      tuning: { minCodePrefixLength: Infinity },
    }).search(query);
  }
  const keys = new Set(hits.map((entry) => entry.key));
  return receipts.flatMap((receipt) => {
    const lines = linesOf(receipt.items, keys);
    return lines.length > 0 ? [{ receipt, lines }] : [];
  });
}

/**
 * The lines of one ticket that sell the product a scanned `code` names,
 * by index, matched like the Comprobantes filter matches a code (see
 * productsByCode) but never by name: a code that names nothing on the
 * ticket matches no line. When the code is the one some of those lines
 * were sold under (the label of a weighed package), only those lines. For
 * the return of a ticket, where the cashier scans what the customer brings
 * back.
 */
export function linesWithCode(
  items: readonly InvoiceItem[],
  code: string,
  templates: readonly ScaleTemplate[] = [],
): number[] {
  const hits = productsByCode(productEntries(items), code.trim(), templates);
  const lines = linesOf(items, new Set(hits.map((entry) => entry.key)));
  // Two packages of one weighed article are two lines, each with its own
  // label, weight and price: the label scanned is that package and no other.
  const spellings = new Set(lookupCandidates(code.trim()));
  const labelled = lines.filter((index) => {
    const item = items[index]!;
    return !item.custom && spellings.has(item.barcode);
  });
  return labelled.length > 0 ? labelled : lines;
}

/** One product on a set of lines: its key, code, the names and codes it was sold under. */
interface ProductEntry {
  key: string;
  code?: string;
  names: Set<string>;
  scanned: Set<string>;
}

/** The products on `items`, grouped by productSalesKey. */
function productEntries(items: Iterable<InvoiceItem>): ProductEntry[] {
  const products = new Map<string, ProductEntry>();
  for (const item of items) {
    const key = productSalesKey(item);
    let product = products.get(key);
    if (!product) {
      product = {
        key,
        code: item.custom ? undefined : key,
        names: new Set(),
        scanned: new Set(),
      };
      products.set(key, product);
    }
    product.names.add(item.name);
    if (!item.custom) product.scanned.add(item.barcode);
  }
  return [...products.values()];
}

/**
 * The products `code` names, resolved like the register resolves a scan:
 * the code as stored, else the first other spelling of it that names one
 * (see lookupCandidates), else the code regardless of case and
 * punctuation; a scale label printed on one of the lines, or through
 * `templates` any label of the article. Empty when it names none.
 */
function productsByCode(
  entries: readonly ProductEntry[],
  code: string,
  templates: readonly ScaleTemplate[],
): ProductEntry[] {
  const wanted = normalizeSearchText(code);
  // The spellings in the register's order, most literal first, and the
  // first that names a product wins: "123" and "0000000000123" may be two
  // products, and "123" means the first only. Last, the code as the search
  // folds it ("ab-123" for "AB-123"), which the register does not try.
  const spellings: ((candidate: string) => boolean)[] = [
    ...lookupCandidates(code).map(
      (spelling) => (candidate: string) => candidate === spelling,
    ),
    (candidate) => normalizeSearchText(candidate) === wanted,
  ];
  for (const isCode of spellings) {
    const hits = entries.filter(
      (entry) =>
        entry.code !== undefined &&
        (isCode(entry.code) || [...entry.scanned].some(isCode)),
    );
    if (hits.length > 0) return hits;
  }
  const articles = new Set(parseScaleBarcode(code, templates)?.catalogBarcodes);
  return entries.filter(
    (entry) => entry.code !== undefined && articles.has(entry.code),
  );
}

/** The indices of the lines of `items` whose product is one of `keys`. */
function linesOf(items: readonly InvoiceItem[], keys: ReadonlySet<string>): number[] {
  return items.flatMap((item, index) =>
    keys.has(productSalesKey(item)) ? [index] : [],
  );
}
