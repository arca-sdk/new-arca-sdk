import type { Infer } from "convex/values";
import type { orderItemValidator } from "./schema";

export type OrderItem = Infer<typeof orderItemValidator>;

export interface OrderTotals {
  /** Sum of the non-voided lines at list price. */
  subtotalCents: number;
  /** What the whole-bill percentage discount takes off; 0 without one. */
  discountCents: number;
  /** What the table actually pays. */
  totalCents: number;
}

/** The lines that count: everything the cashier hasn't voided. */
export function activeItems(items: OrderItem[]): OrderItem[] {
  return items.filter((item) => item.voided === undefined);
}

/**
 * Rounds n/d to the nearest integer, ties to even. Mirror of
 * src/lib/discount.ts (Convex functions can't import from src/), kept
 * identical so the charged total always matches the invoiced total.
 */
function divideHalfEven(n: number, d: number): number {
  const q = Math.floor(n / d);
  const r = n - q * d;
  if (2 * r > d) return q + 1;
  if (2 * r < d) return q;
  return q % 2 === 0 ? q : q + 1;
}

/**
 * Bill math in integer cents. The whole-bill discount is taken per line with
 * half-even rounding — exactly how computeInvoiceAmounts (src/lib/invoice.ts)
 * builds the ARCA invoice — so an emitted factura never differs from the
 * charged total by a rounding cent.
 */
export function orderTotals(
  items: OrderItem[],
  globalDiscountPercent?: number,
): OrderTotals {
  const lines = activeItems(items);
  const subtotalCents = lines.reduce(
    (sum, item) => sum + item.unitPriceCents * item.quantity,
    0,
  );
  const discountCents = globalDiscountPercent
    ? lines.reduce(
        (sum, item) =>
          sum +
          divideHalfEven(
            item.unitPriceCents * item.quantity * globalDiscountPercent,
            100,
          ),
        0,
      )
    : 0;
  return {
    subtotalCents,
    discountCents,
    totalCents: subtotalCents - discountCents,
  };
}
