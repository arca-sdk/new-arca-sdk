import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

/**
 * An invoice as `listInvoices` / `listRecentInvoices` return it: the stored
 * row plus the credit-note links the query resolved against the whole table.
 */
export type InvoiceListRow = FunctionReturnType<
  typeof api.invoices.listInvoices
>[number];

/** A sale recorded without an ARCA invoice, as `listSales` returns it. */
export type SaleRow = FunctionReturnType<typeof api.sales.listSales>[number];
