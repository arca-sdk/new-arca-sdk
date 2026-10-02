/**
 * What every app's receipt lists have in common, whatever else their rows
 * carry: what kind of receipt a row is, its status, and what a list of them
 * adds up to.
 */

/**
 * What a row is: a factura (approved or rejected), a nota de crédito
 * against one, a ticket without invoice, or a devolución against one.
 */
export type ReceiptKind = "invoice" | "creditNote" | "sale" | "return";

/**
 * Aprobada / Rechazada for facturas and notas de crédito; Sin factura,
 * Factura pendiente (its emission ended without ARCA's answer) or
 * Devolución for the rest.
 */
export type ReceiptStatus =
  | "approved"
  | "rejected"
  | "sale"
  | "pendingInvoice"
  | "return";

/** Whether a receipt takes money out of the day (a nota de crédito, a devolución). */
export function isRefund(receipt: { kind: ReceiptKind }): boolean {
  return receipt.kind === "creditNote" || receipt.kind === "return";
}

export interface ReceiptSums {
  invoicedCents: number;
  salesCents: number;
  invoices: number;
  rejected: number;
  creditNotes: number;
  sales: number;
  returns: number;
}

/**
 * What a list of receipts adds up to: facturas and tickets in, approved
 * notas de crédito and devoluciones out, each side counted. Rejected
 * attempts count for nothing.
 */
export function sumReceipts(
  receipts: readonly {
    kind: ReceiptKind;
    status: ReceiptStatus;
    totalCents: number;
  }[],
): ReceiptSums {
  const sums: ReceiptSums = {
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
