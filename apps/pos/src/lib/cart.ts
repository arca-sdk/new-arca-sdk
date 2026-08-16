import type { ProductDiscount } from "@arca-sdk/core/invoice";

/**
 * What a scan needs to know about a product. Structurally satisfied by the
 * Convex `Doc<"products">` rows the catalog query returns.
 */
export interface ScannedProduct {
  barcode: string;
  name: string;
  unitPriceCents: number;
  discount?: ProductDiscount;
  /** Whether a whole-ticket discount also applies to this product; absent → yes. */
  globalDiscountApplies?: boolean;
}

export interface CartLine {
  barcode: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  discount?: ProductDiscount;
  globalDiscountApplies?: boolean;
}

/**
 * Adds a scanned product to the ticket. Scanning a barcode that is already on
 * the ticket must not create a second line: the existing line's quantity goes
 * up by one AND the line moves to the end of the list, so the cashier always
 * sees the item they just scanned at the bottom, next to the running total.
 */
export function addScan(
  lines: readonly CartLine[],
  product: ScannedProduct,
): CartLine[] {
  const existing = lines.find((line) => line.barcode === product.barcode);
  const rest = existing
    ? lines.filter((line) => line.barcode !== product.barcode)
    : [...lines];
  return [
    ...rest,
    existing
      ? { ...existing, quantity: existing.quantity + 1 }
      : {
          barcode: product.barcode,
          name: product.name,
          unitPriceCents: product.unitPriceCents,
          quantity: 1,
          discount: product.discount,
          globalDiscountApplies: product.globalDiscountApplies,
        },
  ];
}

/**
 * Sets a line's quantity in place (no reordering — the cashier is correcting
 * a count, not scanning). Dropping to zero removes the line.
 */
export function setQuantity(
  lines: readonly CartLine[],
  barcode: string,
  quantity: number,
): CartLine[] {
  if (quantity <= 0) return removeLine(lines, barcode);
  return lines.map((line) =>
    line.barcode === barcode ? { ...line, quantity } : line,
  );
}

export function removeLine(lines: readonly CartLine[], barcode: string): CartLine[] {
  return lines.filter((line) => line.barcode !== barcode);
}

export function lineTotalCents(line: CartLine): number {
  return line.unitPriceCents * line.quantity;
}

export function cartTotalCents(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + lineTotalCents(line), 0);
}
