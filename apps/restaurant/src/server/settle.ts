import {
  ArcaAmbiguousEmissionError,
  emitVoucher,
  isUnansweredEmission,
  underEmissionClaim,
  type ClaimedEmit,
  type EmissionClaimStore,
} from "@arca-sdk/core";
import {
  availableInvoiceClasses,
  computeInvoiceAmounts,
  fecaeAmountFields,
  DOC_TIPO_OTRO,
  finalLineTotalCents,
  INVOICE_CLASS_BY_VOUCHER_TYPE,
  invoiceClassLabel,
  resolveReceptor,
  VOUCHER_TYPE_BY_CLASS,
  type InvoiceClass,
} from "@arca-sdk/core/invoice";
import { formatVoucher, todayInBuenosAires } from "@arca-sdk/core/format";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { getArcaClient, loadArcaConfig } from "./arca";
import { requireCashierSession, type StaffSession } from "./auth";
import { callConvex } from "./convex";
import { withErrorDetail } from "./settings";

const invoiceClassSchema = z.enum(["A", "ALEY", "B", "C"]);

const receptorFields = {
  /** Class-A family (A/ALEY): receiver CUIT (required). */
  receptorCuit: z.string().trim().optional(),
  /** Class-A family: receiver's IVA condition (defaults to Responsable Inscripto). */
  receptorCondicionIVAId: z.number().int().optional(),
  /** Factura B: optional DNI or CUIT (needed above the RG 4444 threshold). */
  receptorDoc: z.string().trim().optional(),
};

const settleSchema = z.object({
  tableId: z.string().min(1),
  /**
   * The comanda the cashier has on screen: the table may have got another
   * one since, for the same total. Absent from pages loaded before it was
   * sent.
   */
  orderId: z.string().min(1).optional(),
  paymentMethod: z.enum(["cash", "card", "transfer", "other"]),
  /** What the cashier saw on screen; the close is refused if it went stale. */
  expectedTotalCents: z.number().int().positive(),
  emitInvoice: z.boolean(),
  /** Required when emitInvoice. */
  invoiceClass: invoiceClassSchema.optional(),
  ...receptorFields,
  /**
   * Sent by pages that know the factura is emitted under an idempotency
   * claim (see underOperationClaim). The claim itself is the comanda's
   * (see orderOperationId), so whichever page or session retries, a second
   * voucher is never authorized and one whose answer got lost is looked up
   * before emitting another. Absent from pages loaded before claims
   * existed, which emit without one, as they did.
   */
  operationId: z.string().uuid().optional(),
  /**
   * The page knows the pending outcome (see SettleResult.invoicePending):
   * when ARCA does not answer, the table is settled anyway with its factura
   * pending. Pages loaded before it existed keep the table open instead.
   */
  acceptsPending: z.boolean().optional(),
});

/** ARCA's answer to one factura, as the cashier is shown it. */
export interface InvoiceOutcome {
  status: "approved" | "rejected";
  invoiceClass: InvoiceClass;
  voucherType: number;
  voucherNumber: number;
  pointOfSale: number;
  cae?: string;
  /** yyyymmdd */
  caeExpiration?: string;
  errors: { code: number; msg: string }[];
  observations: { code: number; msg: string }[];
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
  /**
   * The factura the table was settled waiting on: its emission ended
   * without ARCA's answer, so the payment was recorded and the factura is
   * retried from the history (see invoiceOrder). Absent otherwise.
   */
  invoicePending?: { invoiceClass: InvoiceClass };
}

/** The class and receiver of a factura as the cashier entered them. */
type InvoiceChoice = Omit<
  NonNullable<Doc<"orders">["pendingInvoice"]>,
  "operationId"
>;

/** A comanda's factura about to be emitted. */
interface OrderFacturaDraft {
  choice: InvoiceChoice;
  orderId: Id<"orders">;
  /** The lines that count, as getSettleInfo and invoiceableOrder bill them. */
  lines: {
    name: string;
    unitPriceCents: number;
    quantity: number;
    ivaRateId?: number;
  }[];
  globalDiscountPercent?: number;
  /** What the table pays (or paid); the factura must be for exactly this. */
  totalCents: number;
}

/**
 * Runs an ARCA emission under its idempotency claim (see underEmissionClaim),
 * kept in Convex's invoiceOperations. The key is claimed atomically before
 * WSFE is asked anything, so a concurrent request is refused instead of
 * authorizing a second voucher, and a retry after a lost response gets the
 * recorded voucher back through `onRecorded`. Rejected attempts are not
 * replayed — a retry gets a fresh request.
 *
 * `run` emits through the `emit` it receives, which notes the voucher on
 * the claim before FECAESolicitar is sent. If the request then ends without
 * ARCA's answer (and FECompConsultar can't settle it), the claim keeps that
 * voucher and the retry looks it up before asking for another — the same
 * comanda is never invoiced twice. A failure before anything was sent frees
 * the claim; once ARCA answered, only recordInvoice may resolve it.
 */
function underOperationClaim<T>(
  session: StaffSession,
  operationId: string,
  onRecorded: (row: Doc<"invoices">) => T,
  run: (emit: ClaimedEmit) => Promise<T>,
): Promise<T> {
  const store: EmissionClaimStore<Doc<"invoices">> = {
    claim: () =>
      callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.claimOperation, { operationId }),
      ),
    noteAttempt: async (attempt, token) => {
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.noteOperationAttempt, {
          operationId,
          token,
          attempt,
        }),
      );
    },
    release: async (token) => {
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.invoices.releaseOperation, { operationId, token }),
      ).catch((releaseError: unknown) => {
        console.error("[Liberación de operación]", releaseError);
      });
    },
    isRecordedElsewhere: (voucher) =>
      callConvex(session.convex, (convex) =>
        convex.query(api.invoices.isVoucherRecordedElsewhere, {
          operationId,
          ...voucher,
        }),
      ),
  };
  return underEmissionClaim(store, onRecorded, run, {
    pending:
      "Ya hay una factura en curso o sin resultado registrado para esta " +
      "comanda. Esperá unos minutos y reintentá sin cambiar los datos: se " +
      "consulta a ARCA antes de emitir de nuevo.",
    ambiguous:
      "No se pudo confirmar si ARCA autorizó la factura. Reintentá sin " +
      "cambiar los datos: se consulta a ARCA antes de emitir de nuevo, así " +
      "no se duplica.",
  });
}

/** ARCA's answer as a previous attempt recorded it, for a replay. */
function outcomeFromRecorded(row: Doc<"invoices">): InvoiceOutcome {
  const invoiceClass = INVOICE_CLASS_BY_VOUCHER_TYPE[row.voucherType];
  if (!invoiceClass) {
    throw new Error(
      `La factura registrada tiene un tipo inesperado (${row.voucherType}).`,
    );
  }
  return {
    status: row.status,
    invoiceClass,
    voucherType: row.voucherType,
    voucherNumber: row.voucherNumber,
    pointOfSale: row.pointOfSale,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    errors: row.errors ?? [],
    observations: row.observations ?? [],
  };
}

/**
 * Emits the factura of one comanda through `emit` and records ARCA's
 * answer, approved or rejected, with the comanda's lines. WSFEv1 authorizes
 * voucher totals, not line items — the item detail is recorded alongside
 * the invoice in Convex and belongs on the printed ticket.
 *
 * `hooks.beforeEmit` runs once the request is known to be valid and before
 * anything is asked of ARCA; if it throws, nothing is sent. When the
 * emission then fails, `hooks.onFailed` runs before the error goes on, and
 * is told whether ARCA's answer is what is missing (see
 * isUnansweredEmission).
 */
async function emitOrderFactura(
  session: StaffSession,
  draft: OrderFacturaDraft,
  operationId: string | undefined,
  emit: ClaimedEmit,
  hooks: {
    beforeEmit?: () => Promise<void>;
    onFailed?: (error: unknown, unanswered: boolean) => Promise<void>;
  } = {},
): Promise<InvoiceOutcome & { invoiceId: Id<"invoices"> }> {
  const config = await loadArcaConfig(session);
  const client = getArcaClient(session, config);
  const { invoiceClass } = draft.choice;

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
  const receptor = resolveReceptor(draft.choice, config.cuit);

  // The comanda's lines carry no per-line discounts; the whole-bill
  // percentage applies to every line (globalDiscountApplies defaults on).
  const { globalDiscountPercent } = draft;
  const amounts = computeInvoiceAmounts(draft.lines, globalDiscountPercent);
  if (amounts.totalCents <= 0) {
    throw new Error("El total con descuentos debe ser mayor a cero.");
  }
  if (amounts.totalCents !== draft.totalCents) {
    throw new Error(
      "El total de la factura no coincide con lo que se cobró a la mesa.",
    );
  }

  await hooks.beforeEmit?.();
  const emission = await emit(client.wsfe, {
    pointOfSale: config.pointOfSale,
    voucherType: VOUCHER_TYPE_BY_CLASS[invoiceClass],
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
  }).catch(async (error: unknown) => {
    await hooks.onFailed?.(error, isUnansweredEmission(error));
    throw error;
  });
  // The voucher ARCA answered about: a reconciled retry gets back the one
  // its first attempt requested.
  const { pointOfSale, voucherType, voucherNumber } = emission.voucher;
  const { status, cae, caeExpiration, errors, observations } = emission;

  // Approved AND rejected attempts are both recorded, like apps/pos.
  const invoiceId = await callConvex(session.convex, (convex) =>
    convex.mutation(api.invoices.recordInvoice, {
      createdAt: Date.now(),
      environment: config.environment,
      cuit: config.cuit,
      pointOfSale,
      voucherType,
      voucherNumber,
      amount: amounts.totalCents / 100,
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
      orderId: draft.orderId,
      items: draft.lines.map((line) => ({
        ...line,
        totalCents: finalLineTotalCents(line, globalDiscountPercent),
      })),
      observations: observations.length > 0 ? observations : undefined,
      errors: errors.length > 0 ? errors : undefined,
      operationId,
    }),
  );

  return {
    invoiceId,
    status,
    invoiceClass,
    voucherType,
    voucherNumber,
    pointOfSale,
    cae,
    caeExpiration,
    errors,
    observations,
  };
}

/**
 * A page loaded before claims existed emits without one, as it always did:
 * a lost answer is looked up at ARCA (see emitVoucher), and if even that
 * stays unknown the table is left open and the cashier told which voucher
 * to check, since emitting again blindly could invoice the comanda twice.
 */
const emitWithoutClaim: ClaimedEmit = (wsfe, request) =>
  emitVoucher(wsfe, request).catch((error: unknown) => {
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

/**
 * The idempotency key of a comanda's factura: one per comanda, whether it
 * is emitted on settle or from the history, and whichever page asks. A key
 * made up by the page would be lost with it: after an answer ARCA never
 * delivered, a reloaded page would emit a second voucher under a new key.
 */
function orderOperationId(orderId: Id<"orders">): string {
  return `invoice-order:${orderId}`;
}

/** Carries the pending outcome out of the claim, which must see a failure to keep the attempt. */
class InvoiceLeftPending extends Error {
  constructor(cause: unknown) {
    super("La factura quedó pendiente de confirmar.", { cause });
  }
}

/**
 * Settles a table: optionally emits the ARCA factura for the comanda's total
 * and then closes the order, records the payment and frees the table.
 *
 * The client only sends the tableId and what it saw on screen
 * (`expectedTotalCents`); the billable lines and the authoritative total come
 * from Convex, so the browser can't tamper with the amount.
 *
 * A rejected factura throws *without* closing the order: the table stays
 * occupied so the cashier can fix the problem and retry. A factura ARCA
 * does not answer (unreachable, or the answer lost) settles the table with
 * the factura pending, when the page accepts it (`acceptsPending`): the
 * guests have paid and leave, and the factura is retried from the history,
 * under the same claim, so a voucher ARCA did authorize is recovered
 * instead of emitted again (see invoiceOrder).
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
      if (data.orderId !== undefined && data.orderId !== info.orderId) {
        throw new Error(
          `La mesa ${info.tableNumber} ya tiene otra comanda: la que estabas cobrando se cerró o se canceló. Revisá y volvé a intentar.`,
        );
      }
      if (info.totals.totalCents !== data.expectedTotalCents) {
        throw new Error(
          `La comanda de la mesa ${info.tableNumber} cambió mientras cobrabas: el total ahora es distinto. Revisá y volvé a intentar.`,
        );
      }
      const totalCents = info.totals.totalCents;
      const close = (
        settled: {
          invoiceId?: Id<"invoices">;
          pendingInvoice?: NonNullable<Doc<"orders">["pendingInvoice"]>;
        } = {},
      ) =>
        callConvex(session.convex, (convex) =>
          convex.mutation(api.orders.closeOrder, {
            tableId,
            orderId: info.orderId,
            method: data.paymentMethod,
            expectedTotalCents: data.expectedTotalCents,
            ...settled,
          }),
        );

      if (!data.emitInvoice) {
        await close();
        return { totalCents, invoice: null };
      }

      // The comanda already has its factura (ARCA approved it and closing
      // the table failed, whatever request that was): it is settled with
      // that one, never invoiced a second time.
      if (info.invoice) {
        const { invoiceId, ...recorded } = info.invoice;
        await close({ invoiceId });
        return { totalCents, invoice: { status: "approved", ...recorded } };
      }

      if (!data.invoiceClass) {
        throw new Error("Elegí la clase de factura a emitir.");
      }
      const choice: InvoiceChoice = {
        invoiceClass: data.invoiceClass,
        receptorCuit: data.receptorCuit,
        receptorCondicionIVAId: data.receptorCondicionIVAId,
        receptorDoc: data.receptorDoc,
      };
      const draft: OrderFacturaDraft = {
        choice,
        orderId: info.orderId,
        lines: info.items,
        globalDiscountPercent: info.globalDiscountPercent ?? undefined,
        totalCents,
      };

      let invoice: InvoiceOutcome & { invoiceId: Id<"invoices"> };
      if (data.operationId === undefined) {
        invoice = await emitOrderFactura(session, draft, undefined, emitWithoutClaim);
      } else {
        const operationId = orderOperationId(info.orderId);
        const outcome = await underOperationClaim<
          InvoiceOutcome & { invoiceId: Id<"invoices"> }
        >(
          session,
          operationId,
          // A replay whose factura was already authorized and recorded:
          // the table is settled with it.
          (row) => ({ ...outcomeFromRecorded(row), invoiceId: row._id }),
          (emit) =>
            emitOrderFactura(session, draft, operationId, emit, {
              onFailed: async (error, unanswered) => {
                if (!unanswered || !data.acceptsPending) return;
                const closed = await close({
                  pendingInvoice: { operationId, ...choice },
                }).then(
                  () => true,
                  (closeError: unknown) => {
                    // Nothing was saved: the table stays open, and the
                    // error tells the cashier to retry it untouched.
                    console.error("[Mesa con factura pendiente]", closeError);
                    return false;
                  },
                );
                if (closed) throw new InvoiceLeftPending(error);
              },
            }),
        ).catch((error: unknown) => {
          if (error instanceof InvoiceLeftPending) {
            console.error("[Factura pendiente]", error.cause);
            return undefined;
          }
          throw error;
        });
        if (!outcome) {
          return {
            totalCents,
            invoice: null,
            invoicePending: { invoiceClass: choice.invoiceClass },
          };
        }
        invoice = outcome;
      }

      if (invoice.status === "rejected") {
        const messages = [...invoice.errors, ...invoice.observations]
          .map((e) => `[${e.code}] ${e.msg}`)
          .join("; ");
        // The order stays open: the cashier fixes the problem and retries.
        throw new Error(
          `ARCA rechazó la factura${messages ? `: ${messages}` : "."}`,
        );
      }

      await close({ invoiceId: invoice.invoiceId });

      return {
        totalCents,
        invoice: {
          status: invoice.status,
          voucherType: invoice.voucherType,
          voucherNumber: invoice.voucherNumber,
          pointOfSale: invoice.pointOfSale,
          cae: invoice.cae,
          caeExpiration: invoice.caeExpiration,
        },
      };
    }),
  );

const invoiceOrderSchema = z.object({
  orderId: z.string().min(1),
  invoiceClass: invoiceClassSchema,
  ...receptorFields,
});

export type InvoiceOrderInput = z.input<typeof invoiceOrderSchema>;

/**
 * Issues the factura of a comanda settled without one: the cashier settled
 * without it and the guests asked for it afterwards, or its emission was
 * left pending because ARCA did not answer (then this is its retry, and the
 * class and receiver are the pending ones, whatever the caller sends).
 *
 * Idempotent per comanda: the claim is the pending factura's, or else keyed
 * by the comanda, so a second request never emits a second factura, and a
 * voucher ARCA authorized without the answer arriving is recovered with
 * FECompConsultar instead of emitted again.
 */
export const invoiceOrder = createServerFn({ method: "POST" })
  .validator(invoiceOrderSchema)
  .handler(({ data }): Promise<InvoiceOutcome> =>
    withErrorDetail("Facturación de comanda", async () => {
      const session = await requireCashierSession();
      const found = await callConvex(session.convex, (convex) =>
        convex.query(api.orders.getInvoiceableOrder, {
          orderId: data.orderId as Id<"orders">,
        }),
      );
      if (!found) {
        throw new Error("Esa comanda ya tiene su factura.");
      }
      const operationId =
        found.pendingInvoice?.operationId ?? orderOperationId(found.orderId);
      // A comanda waiting on a factura repeats exactly that one: only the
      // same request can be matched to the voucher the claim remembers.
      const { operationId: _, ...choice } = found.pendingInvoice ?? {
        operationId,
        invoiceClass: data.invoiceClass,
        receptorCuit: data.receptorCuit,
        receptorCondicionIVAId: data.receptorCondicionIVAId,
        receptorDoc: data.receptorDoc,
      };
      return await underOperationClaim(
        session,
        operationId,
        outcomeFromRecorded,
        async (emit) => {
          const { invoiceId: _invoiceId, ...outcome } = await emitOrderFactura(
            session,
            {
              choice,
              orderId: found.orderId,
              lines: found.items,
              globalDiscountPercent: found.globalDiscountPercent,
              totalCents: found.totalCents,
            },
            operationId,
            emit,
            {
              // The comanda is flagged as waiting on this factura BEFORE
              // ARCA is asked, and nothing is sent if the flag cannot be
              // written. The write also proves this claim is the one
              // invoicing the comanda: it throws if another operation
              // flagged it since `found` was read.
              beforeEmit: async () => {
                await callConvex(session.convex, (convex) =>
                  convex.mutation(api.orders.markPendingInvoice, {
                    orderId: found.orderId,
                    pendingInvoice: { operationId, ...choice },
                  }),
                );
              },
              // A failure that is not ARCA's silence sent nothing the
              // comanda could be waiting on, so a flag put on just now
              // comes off again (one already there belongs to an earlier,
              // unresolved attempt).
              onFailed: async (_error, unanswered) => {
                if (unanswered || found.pendingInvoice) return;
                await callConvex(session.convex, (convex) =>
                  convex.mutation(api.orders.clearPendingInvoice, {
                    orderId: found.orderId,
                    operationId,
                  }),
                ).catch((clearError: unknown) => {
                  console.error("[Factura pendiente]", clearError);
                });
              },
            },
          );
          return outcome;
        },
      );
    }),
  );
