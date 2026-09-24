import { describeErrorChain } from "@arca-sdk/core";
import {
  assertInvoiceClassAllowed,
  resolveReceptor,
} from "@arca-sdk/core/invoice";
import {
  createPointClient,
  mapOrderStatus,
  MercadoPagoApiError,
  paymentInfoFromOrder,
  type PointOrder,
  type PointTerminal,
} from "@arca-sdk/payments/lib/mercadopago-point";
import {
  needsAttention,
  terminalPaymentMethod,
} from "@arca-sdk/payments/lib/terminal-payment";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { loadArcaConfig } from "./arca";
import { requireSession, type UserSession } from "./auth";
import { callConvex } from "./convex";
import { decrypt, encrypt, type EncryptedValue } from "./crypto";
import {
  emitCartFactura,
  globalDiscountPercentSchema,
  invoiceChoiceSchema,
  InvoiceLeftPending,
  itemsSchema,
  priceCart,
  resultFromRecorded,
  underOperationClaim,
  utcOffsetMinutesSchema,
  withErrorDetail,
  type CreateInvoiceResult,
  type CreateSaleResult,
} from "./functions";

/**
 * Mercado Pago Point: the register pushes the ticket total to the paired
 * terminal, the customer pays there (card or QR), and the factura is emitted
 * as soon as Mercado Pago reports the charge approved. Everything that needs
 * the merchant's access token runs here, on the server; the browser only
 * ever sees the terminalPayments row.
 */

/** How long the terminal keeps showing the charge (ISO 8601 duration + ms). */
const ORDER_EXPIRATION = "PT10M";
const ORDER_EXPIRATION_MS = 10 * 60 * 1000;

/** Row of mercadoPagoConfig as stored (token is ciphertext). */
interface MercadoPagoConfigRow {
  _id: string;
  orgId: string;
  accessToken: EncryptedValue;
  terminalId?: string;
  printOnTerminal?: boolean;
}

interface MercadoPagoConfig {
  accessToken: string;
  terminalId?: string;
  printOnTerminal: boolean;
}

export type TerminalPaymentRow = Doc<"terminalPayments">;

export type TerminalSettingsView =
  | { configured: false }
  | { configured: true; terminalId?: string; printOnTerminal: boolean };

async function loadMercadoPagoConfig(
  session: UserSession,
): Promise<MercadoPagoConfig> {
  const row = (await callConvex(session.convex, (client) =>
    client.query(api.mercadopago.getCredentials, {}),
  )) as MercadoPagoConfigRow | null;
  if (!row) {
    throw new Error(
      "Mercado Pago Point no está configurado. Cargá el token de acceso y la terminal en Configuración.",
    );
  }
  return {
    accessToken: decrypt(row.accessToken),
    terminalId: row.terminalId,
    printOnTerminal: row.printOnTerminal ?? false,
  };
}

/** The token typed in the settings form, or the saved one when omitted. */
async function resolveAccessToken(
  session: UserSession,
  typed: string | undefined,
): Promise<string> {
  if (typed) return typed;
  return (await loadMercadoPagoConfig(session)).accessToken;
}

export const getTerminalSettings = createServerFn({ method: "GET" }).handler(
  () =>
    withErrorDetail("Lectura de Mercado Pago", async () => {
      const session = await requireSession();
      return (await callConvex(session.convex, (client) =>
        client.query(api.mercadopago.getSettings, {}),
      )) as TerminalSettingsView;
    }),
);

export const saveTerminalSettings = createServerFn({ method: "POST" })
  .validator(
    z.object({
      /** Optional on update: omit to keep the stored token. */
      accessToken: z.string().trim().min(1).optional(),
      terminalId: z.string().trim().min(1).max(80).optional(),
      printOnTerminal: z.boolean(),
    }),
  )
  .handler(({ data }) =>
    withErrorDetail("Guardado de Mercado Pago", async () => {
      const session = await requireSession();
      await callConvex(session.convex, (client) =>
        client.mutation(api.mercadopago.saveConfig, {
          // Encrypted here, so Convex only ever sees ciphertext.
          accessToken: data.accessToken ? encrypt(data.accessToken) : undefined,
          terminalId: data.terminalId,
          printOnTerminal: data.printOnTerminal,
        }),
      );
      return { ok: true as const };
    }),
  );

export const removeTerminalSettings = createServerFn({ method: "POST" }).handler(
  () =>
    withErrorDetail("Desvinculación de Mercado Pago", async () => {
      const session = await requireSession();
      await callConvex(session.convex, (client) =>
        client.mutation(api.mercadopago.removeConfig, {}),
      );
      return { ok: true as const };
    }),
);

/** The terminals paired to the account of the given (or saved) token. */
export const listTerminals = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().trim().min(1).optional() }))
  .handler(({ data }): Promise<PointTerminal[]> =>
    withErrorDetail("Consulta de terminales", async () => {
      const session = await requireSession();
      const accessToken = await resolveAccessToken(session, data.accessToken);
      return await createPointClient({ accessToken }).listTerminals();
    }),
  );

export const setTerminalOperatingMode = createServerFn({ method: "POST" })
  .validator(
    z.object({
      terminalId: z.string().trim().min(1),
      mode: z.enum(["PDV", "STANDALONE"]),
      accessToken: z.string().trim().min(1).optional(),
    }),
  )
  .handler(({ data }): Promise<PointTerminal[]> =>
    withErrorDetail("Cambio de modo de la terminal", async () => {
      const session = await requireSession();
      const accessToken = await resolveAccessToken(session, data.accessToken);
      return await createPointClient({ accessToken }).setOperatingMode(
        data.terminalId,
        data.mode,
      );
    }),
  );

/**
 * A charge as the register asks for it: the cart (priced here, like a
 * factura's), the ticket's discount, the class and receiver, and the key
 * of the factura it turns into. The payment method is not asked: the
 * terminal says how the customer paid (see terminalPaymentMethod).
 */
const startTerminalPaymentSchema = invoiceChoiceSchema.extend({
  items: itemsSchema,
  globalDiscountPercent: globalDiscountPercentSchema,
  /** The cart's idempotency key: the factura's, whatever charge pays it. */
  operationId: z.string().uuid(),
  utcOffsetMinutes: utcOffsetMinutesSchema,
});

/**
 * Sends the ticket total to the terminal. The lines are priced from the
 * catalog and frozen in the terminalPayments row together with the fiscal
 * choices, so the factura emitted later charges exactly what the customer
 * paid. Nothing is asked of ARCA yet: the class and receiver are only
 * validated so a bad request fails before the customer taps the card.
 */
export const startTerminalPayment = createServerFn({ method: "POST" })
  .validator(startTerminalPaymentSchema)
  .handler(({ data }): Promise<TerminalPaymentRow> =>
    withErrorDetail("Cobro con Mercado Pago Point", async () => {
      const session = await requireSession();
      const mercadoPago = await loadMercadoPagoConfig(session);
      if (!mercadoPago.terminalId) {
        throw new Error("Elegí la terminal Point en Configuración.");
      }
      const config = await loadArcaConfig(session);
      assertInvoiceClassAllowed(config, data.invoiceClass);
      resolveReceptor(data, config.cuit);

      const cart = await priceCart(session, data.items, data.globalDiscountPercent);
      if (cart.totalCents <= 0) {
        throw new Error("El total con descuentos debe ser mayor a cero.");
      }

      // The row is opened before Mercado Pago hears about the charge, so an
      // order can never exist without the row the webhook needs. The open is
      // keyed on the operationId: a retry after a lost response gets the
      // charge already on the device back instead of queueing a second one,
      // while a charge that failed on the device is retried as a new order
      // under a new reference (the factura keeps its operationId either way).
      const payment = (await callConvex(session.convex, (convex) =>
        convex.mutation(api.terminalPayments.open, {
          reference: crypto.randomUUID(),
          operationId: data.operationId,
          terminalId: mercadoPago.terminalId!,
          amountCents: cart.totalCents,
          expiresAt: Date.now() + ORDER_EXPIRATION_MS,
          request: {
            items: cart.items,
            invoiceClass: data.invoiceClass,
            globalDiscountPercent: data.globalDiscountPercent,
            receptorCuit: data.receptorCuit,
            receptorCondicionIVAId: data.receptorCondicionIVAId,
            receptorDoc: data.receptorDoc,
            utcOffsetMinutes: data.utcOffsetMinutes,
          },
        }),
      )) as TerminalPaymentRow;
      if (payment.orderId !== undefined) return payment;

      // The reference doubles as Mercado Pago's idempotency key, so finishing
      // a creation the previous attempt lost never queues a second order.
      let order: PointOrder;
      try {
        order = await createPointClient({
          accessToken: mercadoPago.accessToken,
        }).createOrder({
          reference: payment.reference,
          amountCents: payment.amountCents,
          terminalId: payment.terminalId,
          printOnTerminal: mercadoPago.printOnTerminal,
          expiration: ORDER_EXPIRATION,
          description: "Venta en caja",
        });
      } catch (error) {
        // Mercado Pago answered, so no order exists: settle the row and let
        // the next attempt open a new one. A network failure leaves it
        // pending — the order may exist — and the retry finishes it.
        if (error instanceof MercadoPagoApiError) {
          await callConvex(session.convex, (convex) =>
            convex.mutation(api.terminalPayments.applyOrder, {
              reference: payment.reference,
              status: "failed",
              statusDetail: error.message,
            }),
          ).catch((applyError: unknown) => {
            console.error("[Cobro con Point rechazado]", applyError);
          });
        }
        throw error;
      }
      return (await callConvex(session.convex, (convex) =>
        convex.mutation(api.terminalPayments.applyOrder, {
          reference: payment.reference,
          orderId: order.id,
          status: mapOrderStatus(order.status),
          statusDetail: order.status_detail,
        }),
      )) as TerminalPaymentRow;
    }),
  );

export interface TerminalSyncResult {
  payment: TerminalPaymentRow;
  /** The factura emitted (or replayed) by this call, once the charge is paid. */
  invoice?: CreateInvoiceResult;
  /**
   * The charge was paid but ARCA could not answer: the cart was saved as a
   * ticket waiting on its factura, like a factura the register asks for
   * itself (see emitCartFactura), so the customer leaves with that ticket
   * and the factura is retried from here or from the latest tickets.
   */
  sale?: CreateSaleResult;
}

const referenceSchema = z.object({ reference: z.string().uuid() });

/** Why the charge is still waiting on its factura after ARCA went silent. */
const PENDING_INVOICE_MESSAGE =
  "ARCA no respondió, así que la venta quedó guardada como ticket a la " +
  "espera de la factura. Reintentá desde acá o desde Últimos tickets: si " +
  "ARCA llegó a autorizarla se recupera esa, no se emite otra.";

/**
 * Re-reads the charge from Mercado Pago and, once approved, emits its
 * factura under the operationId claim (so a webhook-triggered call and a
 * poll can never emit twice). The emission is the register's own (see
 * emitCartFactura): a paid charge whose factura ARCA could not answer
 * leaves the cart saved as a ticket waiting on it. Emission failures are
 * stored on the row instead of thrown: the card was already charged, and
 * the cashier retries from the panel or the unfinished list.
 */
export const syncTerminalPayment = createServerFn({ method: "POST" })
  .validator(referenceSchema)
  .handler(({ data }): Promise<TerminalSyncResult> =>
    withErrorDetail("Estado del cobro", async () => {
      const session = await requireSession();
      const readRow = () =>
        callConvex(session.convex, (convex) =>
          convex.query(api.terminalPayments.getByReference, {
            reference: data.reference,
          }),
        ) as Promise<TerminalPaymentRow | null>;
      let payment = await readRow();
      if (!payment) throw new Error("No se encontró el cobro.");
      if (!needsAttention(payment)) return { payment };
      if (payment.orderId === undefined) {
        // The order was never confirmed by Mercado Pago (see
        // startTerminalPayment); once its window has passed, no customer can
        // pay it anymore, so the row settles as expired.
        if (Date.now() < payment.expiresAt) return { payment };
        payment = (await callConvex(session.convex, (convex) =>
          convex.mutation(api.terminalPayments.applyOrder, {
            reference: data.reference,
            status: "expired",
            statusDetail: "El cobro no llegó a Mercado Pago.",
          }),
        )) as TerminalPaymentRow;
        return { payment };
      }

      const mercadoPago = await loadMercadoPagoConfig(session);
      const order = await createPointClient({
        accessToken: mercadoPago.accessToken,
      }).getOrder(payment.orderId);
      payment = (await callConvex(session.convex, (convex) =>
        convex.mutation(api.terminalPayments.applyOrder, {
          reference: data.reference,
          status: mapOrderStatus(order.status),
          statusDetail: order.status_detail,
          payment: paymentInfoFromOrder(order),
        }),
      )) as TerminalPaymentRow;
      if (payment.status !== "approved" || payment.invoiceStatus === "approved") {
        return { payment };
      }

      const { request, operationId, amountCents } = payment;
      const info = payment.payment;
      const choice = {
        invoiceClass: request.invoiceClass,
        receptorCuit: request.receptorCuit,
        receptorCondicionIVAId: request.receptorCondicionIVAId,
        receptorDoc: request.receptorDoc,
      };
      const operation = {
        operationId,
        utcOffsetMinutes: request.utcOffsetMinutes,
      };
      try {
        // recordInvoice links the voucher to the charge in the transaction
        // that records it; a replay of a voucher recorded before the charge
        // existed is the one case it could not, so the row is checked after.
        let recorded: Id<"invoices"> | undefined;
        const invoice = await underOperationClaim(
          session,
          operationId,
          (row) => {
            recorded = row._id;
            return resultFromRecorded(row);
          },
          (emit) =>
            emitCartFactura(session, choice, operation, emit, async () => ({
              items: request.items,
              totalCents: amountCents,
              globalDiscountPercent: request.globalDiscountPercent,
              paymentMethod: terminalPaymentMethod(info),
              payment: info,
            })),
        );
        payment = (await readRow()) ?? payment;
        if (payment.invoiceId === undefined && recorded !== undefined) {
          payment = (await callConvex(session.convex, (convex) =>
            convex.mutation(api.terminalPayments.linkInvoice, {
              reference: data.reference,
              invoiceId: recorded,
              invoiceStatus: invoice.status,
            }),
          )) as TerminalPaymentRow;
        }
        return { payment, invoice };
      } catch (error) {
        if (error instanceof InvoiceLeftPending) {
          console.error("[Factura pendiente de cobro con Point]", error.cause);
          payment = (await callConvex(session.convex, (convex) =>
            convex.mutation(api.terminalPayments.linkInvoice, {
              reference: data.reference,
              invoiceError: PENDING_INVOICE_MESSAGE,
            }),
          )) as TerminalPaymentRow;
          return { payment, sale: error.result.sale };
        }
        console.error("[Factura de cobro con Point]", error);
        payment = (await callConvex(session.convex, (convex) =>
          convex.mutation(api.terminalPayments.linkInvoice, {
            reference: data.reference,
            invoiceError: describeErrorChain(error),
          }),
        )) as TerminalPaymentRow;
        return { payment };
      }
    }),
  );

/**
 * Cancels a charge that has not reached the device yet. Once the terminal
 * pulled it, Mercado Pago only accepts the cancellation from the device, so
 * the error says so and the next poll picks up the outcome.
 */
export const cancelTerminalPayment = createServerFn({ method: "POST" })
  .validator(referenceSchema)
  .handler(({ data }): Promise<TerminalPaymentRow> =>
    withErrorDetail("Cancelación del cobro", async () => {
      const session = await requireSession();
      const payment = (await callConvex(session.convex, (convex) =>
        convex.query(api.terminalPayments.getByReference, {
          reference: data.reference,
        }),
      )) as TerminalPaymentRow | null;
      if (!payment) throw new Error("No se encontró el cobro.");
      if (payment.status !== "pending") return payment;
      if (payment.orderId === undefined) {
        // Never confirmed at Mercado Pago: nothing to cancel there.
        return (await callConvex(session.convex, (convex) =>
          convex.mutation(api.terminalPayments.applyOrder, {
            reference: data.reference,
            status: "canceled",
          }),
        )) as TerminalPaymentRow;
      }

      const mercadoPago = await loadMercadoPagoConfig(session);
      let order;
      try {
        order = await createPointClient({
          accessToken: mercadoPago.accessToken,
        }).cancelOrder(payment.orderId);
      } catch (error) {
        throw new Error(
          "Mercado Pago no permitió cancelar desde la caja (el cobro ya está en la terminal): cancelalo en el dispositivo y tocá Actualizar.",
          { cause: error },
        );
      }
      return (await callConvex(session.convex, (convex) =>
        convex.mutation(api.terminalPayments.applyOrder, {
          reference: data.reference,
          status: mapOrderStatus(order.status),
          statusDetail: order.status_detail,
        }),
      )) as TerminalPaymentRow;
    }),
  );

/** Hides a charge from the unfinished list; nothing is sent to Mercado Pago. */
export const dismissTerminalPayment = createServerFn({ method: "POST" })
  .validator(referenceSchema)
  .handler(({ data }) =>
    withErrorDetail("Descarte del cobro", async () => {
      const session = await requireSession();
      await callConvex(session.convex, (convex) =>
        convex.mutation(api.terminalPayments.dismiss, {
          reference: data.reference,
        }),
      );
      return { ok: true as const };
    }),
  );
