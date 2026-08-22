import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  DOC_TIPO_OTRO,
  finalLineTotalCents,
  invoiceClassLabel,
  resolveReceptor,
  VOUCHER_TYPE_BY_CLASS,
} from "@arca-sdk/core/invoice";
import {
  formatCents,
  formatVoucher,
  todayInBuenosAires,
} from "@arca-sdk/core/format";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { getArcaClient, loadArcaConfig } from "./arca";
import { requireCashierSession } from "./auth";
import { callConvex } from "./convex";
import { withErrorDetail } from "./settings";

interface InvoiceDetailMessage {
  code: number;
  msg: string;
}

function toMessages(
  entries: { Code: number; Msg?: string }[] | undefined,
): InvoiceDetailMessage[] {
  if (!entries) return [];
  return entries.map((entry) => ({ code: entry.Code, msg: entry.Msg ?? "" }));
}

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
    /** Remarks ARCA attached to an approved voucher (still worth reading). */
    observations: InvoiceDetailMessage[];
    /** True when a previous attempt had already obtained this CAE. */
    reused: boolean;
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
 * occupied so the cashier can fix the problem and retry. An approved factura
 * whose close then fails is kept and reused by the next attempt, so a retry
 * never double-invoices the comanda.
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

      const close = (invoiceId?: Id<"invoices">) =>
        callConvex(session.convex, (convex) =>
          convex.mutation(api.orders.closeOrder, {
            tableId,
            method: data.paymentMethod,
            expectedTotalCents: data.expectedTotalCents,
            invoiceId,
          }),
        );

      // A previous attempt may have obtained a CAE and then failed to close
      // the order (a line added meanwhile, a dropped connection). ARCA already
      // authorized that factura for this comanda, so it is reused even if the
      // cashier unticked "emitir factura" this time.
      const existing = await callConvex(session.convex, (convex) =>
        convex.query(api.invoices.approvedForOrder, { orderId: info.orderId }),
      );
      if (existing) {
        const invoicedCents = Math.round(existing.amount * 100);
        const label = `${invoiceClassLabel(existing.voucherType)} ${formatVoucher(existing.pointOfSale, existing.voucherNumber)}`;
        if (invoicedCents !== info.totals.totalCents) {
          throw new Error(
            `La mesa ${info.tableNumber} ya tiene emitida la ${label} por ${formatCents(invoicedCents)}, pero la comanda cambió después. Dejá el total como estaba (anulando lo agregado) para cerrarla con esa factura.`,
          );
        }
        await close(existing._id);
        return {
          totalCents: info.totals.totalCents,
          invoice: {
            status: "approved",
            voucherType: existing.voucherType,
            voucherNumber: existing.voucherNumber,
            pointOfSale: existing.pointOfSale,
            cae: existing.cae,
            caeExpiration: existing.caeExpiration,
            observations: existing.observations ?? [],
            reused: true,
          },
        };
      }

      if (!data.emitInvoice) {
        await close();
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
      const amounts = computeInvoiceAmounts(
        lines,
        invoiceClass,
        globalDiscountPercent,
      );
      if (amounts.totalCents <= 0) {
        throw new Error("El total con descuentos debe ser mayor a cero.");
      }
      const amount = amounts.totalCents / 100;

      const last = await client.wsfe.FECompUltimoAutorizado({
        PtoVta: config.pointOfSale,
        CbteTipo: voucherType,
      });
      const lastErrors = toMessages(last.Errors?.Err);
      if (lastErrors.length > 0) {
        throw new Error(
          `FECompUltimoAutorizado falló: ${lastErrors
            .map((e) => `[${e.code}] ${e.msg}`)
            .join("; ")}`,
        );
      }
      const voucherNumber = (last.CbteNro ?? 0) + 1;

      const response = await client.wsfe.FECAESolicitar({
        FeCAEReq: {
          FeCabReq: {
            CantReg: 1,
            PtoVta: config.pointOfSale,
            CbteTipo: voucherType,
          },
          FeDetReq: {
            FECAEDetRequest: [
              {
                Concepto: 1, // Productos
                DocTipo: receptor.docTipo,
                DocNro: receptor.docNro,
                CbteDesde: voucherNumber,
                CbteHasta: voucherNumber,
                CbteFch: todayInBuenosAires(),
                ImpTotal: amount,
                ImpTotConc: 0,
                ImpNeto: amounts.netCents / 100,
                ImpOpEx: 0,
                ImpTrib: 0,
                // C: must be 0 and the Iva array must not be sent (1438/1443).
                // A/B: one AlicIva per rate, Importe = gross − net per bucket.
                ImpIVA: amounts.ivaCents / 100,
                ...(amounts.buckets.length > 0
                  ? {
                      Iva: {
                        AlicIva: amounts.buckets.map((bucket) => ({
                          Id: bucket.id,
                          BaseImp: bucket.baseCents / 100,
                          Importe: bucket.importeCents / 100,
                        })),
                      },
                    }
                  : {}),
                MonId: "PES",
                MonCotiz: 1,
                CondicionIVAReceptorId: receptor.condicionIVAId,
              },
            ],
          },
        },
      });

      const detail = response.FeDetResp?.FECAEDetResponse?.[0];
      const errors = toMessages(response.Errors?.Err);
      const observations = toMessages(detail?.Observaciones?.Obs);

      const status: "approved" | "rejected" =
        detail?.Resultado === "A" ? "approved" : "rejected";
      const cae = detail?.CAE ? detail.CAE : undefined;
      const caeExpiration = detail?.CAEFchVto ? detail.CAEFchVto : undefined;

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
          netAmount: invoiceClass === "C" ? undefined : amounts.netCents / 100,
          ivaAmount: invoiceClass === "C" ? undefined : amounts.ivaCents / 100,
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

      try {
        await close(invoiceId);
      } catch (error) {
        // The CAE is already recorded and approvedForOrder will hand it back
        // on the retry; the cashier must not be told to "facturar" again.
        throw new Error(
          `Se emitió la ${invoiceClassLabel(voucherType)} ${formatVoucher(config.pointOfSale, voucherNumber)}${cae ? ` (CAE ${cae})` : ""} pero la mesa no se cerró. Al reintentar el cobro se reutiliza esa factura, no se emite otra`,
          { cause: error },
        );
      }

      return {
        totalCents: info.totals.totalCents,
        invoice: {
          status,
          voucherType,
          voucherNumber,
          pointOfSale: config.pointOfSale,
          cae,
          caeExpiration,
          observations,
          reused: false,
        },
      };
    }),
  );
