import type { PricedReturnLine } from "@arca-sdk/core/invoice";

/** A stored ticket line (see `invoiceItemValidator` in convex/schema.ts). */
export interface StoredItem {
  barcode: string;
  custom?: boolean;
  productBarcode?: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  ivaRateId?: number;
  totalCents?: number;
  originalLine?: number;
}

/**
 * The lines of a return as they are stored: the identity of each returned
 * line (code, name, unit price, IVA rate), the units given back, the
 * refund as the line's total and the line on the ticket it came from. The
 * pricing rules of the sale (discount, promotion, global-discount opt-out)
 * are left out on purpose: the refund is a share of what was charged, not
 * a rule applied again. Shared by the Convex mutation that records a
 * devolución and the server function that emits a nota de crédito.
 */
export function returnedItems<Item extends StoredItem>(
  items: readonly Item[],
  priced: readonly PricedReturnLine[],
): StoredItem[] {
  return priced.map((entry) => {
    const item = items[entry.line];
    if (!item) {
      throw new Error("La devolución apunta a una línea que el ticket no tiene.");
    }
    return {
      barcode: item.barcode,
      custom: item.custom,
      productBarcode: item.productBarcode,
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: entry.quantity,
      ivaRateId: item.ivaRateId,
      totalCents: entry.refundCents,
      originalLine: entry.line,
    };
  });
}
