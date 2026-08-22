/** Client-safe view of an invoice row stored in Convex. */
export interface InvoiceRow {
  _id: string;
  _creationTime: number;
  createdAt: number;
  environment: "production" | "homologacion";
  cuit: number;
  pointOfSale: number;
  voucherType: number;
  voucherNumber: number;
  amount: number;
  currency: string;
  status: "approved" | "rejected";
  cae?: string;
  caeExpiration?: string;
  observations?: { code: number; msg: string }[];
  errors?: { code: number; msg: string }[];
}
