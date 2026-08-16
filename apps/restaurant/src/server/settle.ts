import { normalizeCuit } from "@arca-sdk/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { finalLineTotalCents } from "#/lib/discount.ts";
import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  CONSUMIDOR_FINAL,
  RECEPTOR_CONDITIONS_A,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "#/lib/invoice.ts";
import { getArcaClient, loadArcaConfig } from "./arca";
import { requireCashierSession } from "./auth";
import { callConvex } from "./convex";
import { withErrorDetail } from "./settings";

/** DocTipo 99 = "Sin identificar" (consumidor final without a document). */
const DOC_TIPO_OTRO = 99;
/** DocTipo 80 = CUIT, 96 = DNI (docs §3.3). */
const DOC_TIPO_CUIT = 80;
const DOC_TIPO_DNI = 96;

interface InvoiceDetailMessage {
  code: number;
  msg: string;
}

/** Today's date as yyyymmdd in the Buenos Aires timezone. */
function todayInBuenosAires(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .replaceAll("-", "");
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
  invoiceClass: z.enum(["A", "B", "C"]).optional(),
  /** Factura A: receiver CUIT (required for class A). */
  receptorCuit: z.string().trim().optional(),
  /** Factura A: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
});

interface Receptor {
  docTipo: number;
  docNro: number;
  condicionIVAId: number;
}

/**
 * Resolves the receiver per class (docs §4.3): A requires an identified CUIT
 * (DocTipo 80, valid range, not the issuer) with an A-compatible IVA
 * condition; B defaults to consumidor final but accepts a DNI/CUIT; C stays
 * consumidor final sin identificar.
 */
function resolveReceptor(
  data: {
    invoiceClass: InvoiceClass;
    receptorCuit?: string;
    receptorCondicionIVAId?: number;
    receptorDoc?: string;
  },
  issuerCuit: number,
): Receptor {
  if (data.invoiceClass === "A") {
    if (!data.receptorCuit) {
      throw new Error("La Factura A requiere el CUIT del receptor.");
    }
    const docNro = normalizeCuit(data.receptorCuit);
    if (docNro < 20_000_000_000 || docNro > 60_000_000_000) {
      throw new Error("El CUIT del receptor está fuera del rango válido.");
    }
    if (docNro === issuerCuit) {
      throw new Error("El receptor no puede ser el mismo emisor.");
    }
    const condicionIVAId = data.receptorCondicionIVAId ?? 1;
    if (!RECEPTOR_CONDITIONS_A.some((c) => c.id === condicionIVAId)) {
      throw new Error(
        "Condición de IVA del receptor inválida para Factura A.",
      );
    }
    return { docTipo: DOC_TIPO_CUIT, docNro, condicionIVAId };
  }

  if (data.invoiceClass === "B" && data.receptorDoc) {
    const digits = data.receptorDoc.replaceAll(/\D/g, "");
    if (digits.length === 11) {
      return {
        docTipo: DOC_TIPO_CUIT,
        docNro: normalizeCuit(digits),
        condicionIVAId: CONSUMIDOR_FINAL,
      };
    }
    if (digits.length >= 6 && digits.length <= 9) {
      return {
        docTipo: DOC_TIPO_DNI,
        docNro: Number(digits),
        condicionIVAId: CONSUMIDOR_FINAL,
      };
    }
    throw new Error(
      "Documento del receptor inválido: se espera un DNI (6 a 9 dígitos) o un CUIT (11 dígitos).",
    );
  }

  return {
    docTipo: DOC_TIPO_OTRO,
    docNro: 0,
    condicionIVAId: CONSUMIDOR_FINAL,
  };
}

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

      const allowedClasses = availableInvoiceClasses(config.issuerIvaCondition);
      if (!allowedClasses.includes(invoiceClass)) {
        throw new Error(
          config.issuerIvaCondition === "monotributo"
            ? "Un Monotributista solo puede emitir Factura C."
            : "Un Responsable Inscripto emite Factura A o B, no C.",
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
