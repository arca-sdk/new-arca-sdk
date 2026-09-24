import { ArcaAmbiguousEmissionError, emitVoucher } from "@arca-sdk/core";
import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  fecaeAmountFields,
  DOC_TIPO_OTRO,
  finalLineTotalCents,
  invoiceClassLabel,
  resolveReceptor,
  VOUCHER_TYPE_BY_CLASS,
} from "@arca-sdk/core/invoice";
import { formatVoucher, todayInBuenosAires } from "@arca-sdk/core/format";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { getArcaClient, loadArcaConfig } from "./arca";
import { requireCashierSession } from "./auth";
import { callConvex } from "./convex";
import { withErrorDetail } from "./settings";

const settleSchema = z.object({
  tableId: z.string().min(1),
  paymentMethod: z.enum(["cash", "card", "transfer", "other"]),
  /** What the cashier saw on screen; the close is refused if it went stale. */
  expectedTotalCents: z.number().int().positive(),
  emitInvoice: z.boolean(),
  /** Required when emitInvoice. */
  invoiceClass: z.enum(["A", "ALEY", "B", "C"]).optional(),
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit: z.string().trim().optional(),
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
});

export interface SettleResult {
  /** What the table paid, in cents. */
  totalCents: number;
  /** The emission outcome; null when the cashier settled without a factura. */
  invoice: null | {
    status: "approved" | "rejected";
    voucherType: number;
    voucherNumber: number;
    pointOfSale: number;
    cae?: string;
    /** yyyymmdd */
    caeExpiration?: string;
  };
}

/**
 * Settles a table: optionally emits the ARCA factura for the comanda's total
 * and then closes the order, records the payment and frees the table.
 *
 * The client only sends the tableId and what it saw on screen
 * (`expectedTotalCents`); the billable lines and the authoritative total come
 * from Convex, so the browser can't tamper with the amount. WSFEv1 authorizes
 * voucher totals, not line items — the item detail is recorded alongside the
 * invoice in Convex and belongs on the printed ticket.
 *
 * A rejected factura throws *without* closing the order: the table stays
 * occupied so the cashier can fix the problem and retry.
 */
export const settleTable = createServerFn({ method: "POST" })
  .validator(settleSchema)
  .handler(({ data }): Promise<SettleResult> =>
    withErrorDetail("Cobro de mesa", async () => {
      const session = await requireCashierSession();
      const tableId = data.tableId as Id<"tables">;

      const info = await callConvex(session.convex, (convex) =>
        convex.query(api.orders.getSettleInfo, { tableId }),
      );
      if (info.totals.totalCents !== data.expectedTotalCents) {
        throw new Error(
          `La comanda de la mesa ${info.tableNumber} cambió mientras cobrabas: el total ahora es distinto. Revisá y volvé a intentar.`,
        );
      }

      if (!data.emitInvoice) {
        await callConvex(session.convex, (convex) =>
          convex.mutation(api.orders.closeOrder, {
            tableId,
            method: data.paymentMethod,
            expectedTotalCents: data.expectedTotalCents,
          }),
        );
        return { totalCents: info.totals.totalCents, invoice: null };
      }

      if (!data.invoiceClass) {
        throw new Error("Elegí la clase de factura a emitir.");
      }
      const invoiceClass = data.invoiceClass;

      const config = await loadArcaConfig(session);
      const client = getArcaClient(session, config);

      const allowedClasses = availableInvoiceClasses(
        config.issuerIvaCondition,
        config.facturaALeyenda,
      );
      if (!allowedClasses.includes(invoiceClass)) {
        throw new Error(
          config.issuerIvaCondition === "monotributo"
            ? "Un Monotributista solo puede emitir Factura C."
            : `Según la configuración del emisor solo se puede emitir ${allowedClasses
                .map((c) => invoiceClassLabel(VOUCHER_TYPE_BY_CLASS[c]))
                .join(" o ")}.`,
        );
      }
      const voucherType = VOUCHER_TYPE_BY_CLASS[invoiceClass];
      const receptor = resolveReceptor(
        { ...data, invoiceClass },
        config.cuit,
      );

      // The comanda's lines carry no per-line discounts; the whole-bill
      // percentage applies to every line (globalDiscountApplies defaults on).
      const globalDiscountPercent = info.globalDiscountPercent ?? undefined;
      const lines = info.items;
      const amounts = computeInvoiceAmounts(lines, globalDiscountPercent);
      if (amounts.totalCents <= 0) {
        throw new Error("El total con descuentos debe ser mayor a cero.");
      }
      const amount = amounts.totalCents / 100;

      // An answer that gets lost is looked up at ARCA before it is taken
      // for a rejection (see emitVoucher). If even that stays unknown the
      // table is left open and nothing is recorded: emitting again blindly
      // could authorize the same comanda twice.
      const emission = await emitVoucher(client.wsfe, {
        pointOfSale: config.pointOfSale,
        voucherType,
        detail: {
          Concepto: 1, // Productos
          DocTipo: receptor.docTipo,
          DocNro: receptor.docNro,
          CbteFch: todayInBuenosAires(),
          ...fecaeAmountFields(amounts, invoiceClass),
          MonId: "PES",
          MonCotiz: 1,
          CondicionIVAReceptorId: receptor.condicionIVAId,
        },
      }).catch((error: unknown) => {
        if (error instanceof ArcaAmbiguousEmissionError) {
          const { voucher } = error;
          throw new Error(
            "No se pudo confirmar si ARCA autorizó la " +
              `${invoiceClassLabel(voucher.voucherType)} ` +
              `${formatVoucher(voucher.pointOfSale, voucher.voucherNumber)}. ` +
              "Antes de volver a cobrar la mesa, revisá en ARCA si ese " +
              "comprobante existe.",
            { cause: error },
          );
        }
        throw error;
      });
      const { voucherNumber } = emission.voucher;
      const { status, cae, caeExpiration, errors, observations } = emission;

      // Approved AND rejected attempts are both recorded, like apps/pos.
      const invoiceId = await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.recordInvoice, {
          createdAt: Date.now(),
          environment: config.environment,
          cuit: config.cuit,
          pointOfSale: config.pointOfSale,
          voucherType,
          voucherNumber,
          amount,
          currency: "PES",
          status,
          cae,
          caeExpiration,
          netAmount: amounts.netCents / 100,
          ivaAmount: amounts.ivaCents / 100,
          receptorDocTipo:
            receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docTipo,
          receptorDocNro:
            receptor.docTipo === DOC_TIPO_OTRO ? undefined : receptor.docNro,
          receptorCondicionIVAId: receptor.condicionIVAId,
          globalDiscountPercent,
          orderId: info.orderId,
          items: lines.map((line) => ({
            ...line,
            totalCents: finalLineTotalCents(line, globalDiscountPercent),
          })),
          observations: observations.length > 0 ? observations : undefined,
          errors: errors.length > 0 ? errors : undefined,
        }),
      );

      if (status === "rejected") {
        const messages = [...errors, ...observations]
          .map((e) => `[${e.code}] ${e.msg}`)
          .join("; ");
        // The order stays open: the cashier fixes the problem and retries.
        throw new Error(
          `ARCA rechazó la factura${messages ? `: ${messages}` : "."}`,
        );
      }

      await callConvex(session.convex, (convex) =>
        convex.mutation(api.orders.closeOrder, {
          tableId,
          method: data.paymentMethod,
          expectedTotalCents: data.expectedTotalCents,
          invoiceId,
        }),
      );

      return {
        totalCents: info.totals.totalCents,
        invoice: {
          status,
          voucherType,
          voucherNumber,
          pointOfSale: config.pointOfSale,
          cae,
          caeExpiration,
        },
      };
    }),
  );
