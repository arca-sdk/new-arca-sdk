import { DOC_TIPO_OTRO, invoiceClassLabel } from "@arca-sdk/core/invoice";
import { formatVoucher } from "@arca-sdk/core/format";
import type { BusinessInfo, PrintableInvoice } from "@arca-sdk/print/lib/receipt";
import type { InvoiceListRow } from "#/lib/types";
import type { SettingsView } from "#/server/functions";

export type ConfiguredSettings = Extract<SettingsView, { configured: true }>;

/**
 * The ticket header as configured now. Reprints carry it too, rather than a
 * snapshot taken when the ticket was emitted; the fiscal fields (CUIT, point
 * of sale, CAE, amounts) do come from the stored row.
 */
export function businessInfo(settings: ConfiguredSettings): BusinessInfo {
  return {
    name: settings.businessName,
    address: settings.businessAddress,
    grossIncome: settings.grossIncome,
    activityStart: settings.activityStart,
    ivaCondition: settings.issuerIvaCondition,
  };
}

/** The "Asociado" ticket line for a nota de crédito. */
export function asociadoRef(original: {
  voucherType: number;
  pointOfSale: number;
  voucherNumber: number;
}): { label: string; voucher: string } {
  return {
    label: invoiceClassLabel(original.voucherType),
    voucher: formatVoucher(original.pointOfSale, original.voucherNumber),
  };
}

/** What the thermal ticket of a stored row shows; undefined when there is nothing to print. */
export function rowToPrintable(row: InvoiceListRow): PrintableInvoice | undefined {
  if (row.status !== "approved" || !row.cae) return undefined;
  return {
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
    // Rows recorded before receptor support default to sin identificar (99/0).
    docTipo: row.receptorDocTipo ?? DOC_TIPO_OTRO,
    docNro: row.receptorDocNro ?? 0,
    receptorCondicionIVAId: row.receptorCondicionIVAId,
    netAmount: row.netAmount,
    ivaAmount: row.ivaAmount,
    asociado: row.annuls ? asociadoRef(row.annuls) : undefined,
  };
}
