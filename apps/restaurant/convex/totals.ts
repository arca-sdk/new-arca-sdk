import type { Infer } from "convex/values";
import { cartTotals } from "@arca-sdk/core/invoice";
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
 * Bill math in integer cents, delegated to the same cartTotals that
 * computeInvoiceAmounts (@arca-sdk/core/invoice) builds the ARCA invoice
 * from — the whole-bill discount is taken per line with half-even rounding —
 * so an emitted factura never differs from the charged total by a cent.
 */
export function orderTotals(
  items: OrderItem[],
  globalDiscountPercent?: number,
): OrderTotals {
  const totals = cartTotals(activeItems(items), globalDiscountPercent);
  return {
    subtotalCents: totals.listCents,
    discountCents: totals.globalDiscountCents,
    totalCents: totals.totalCents,
  };
}
