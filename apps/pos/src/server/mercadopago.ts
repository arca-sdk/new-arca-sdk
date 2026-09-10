import { describeErrorChain } from "@arca-sdk/core";
import { computeInvoiceAmounts, resolveReceptor } from "@arca-sdk/core/invoice";
import {
  createPointClient,
  mapOrderStatus,
  paymentInfoFromOrder,
  type PointTerminal,
} from "@arca-sdk/payments/lib/mercadopago-point";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { loadArcaConfig } from "./arca";
import { requireSession, type UserSession } from "./auth";
import { callConvex } from "./convex";
import { decrypt, encrypt, type EncryptedValue } from "./crypto";
import {
  assertClassAllowed,
  createInvoiceSchema,
  emitInvoice,
  resolveLines,
  withErrorDetail,
  withInvoiceOperation,
  type CreateInvoiceResult,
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
  userId: string;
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
 * Sends the ticket total to the terminal. The lines are priced from the
 * catalog and frozen in the terminalPayments row together with the fiscal
 * choices, so the factura emitted later charges exactly what the customer
 * paid. Nothing is asked of ARCA yet: the class and receiver are only
 * validated so a bad request fails before the customer taps the card.
 */
export const startTerminalPayment = createServerFn({ method: "POST" })
  .validator(createInvoiceSchema)
  .handler(({ data }): Promise<TerminalPaymentRow> =>
    withErrorDetail("Cobro con Mercado Pago Point", async () => {
      const session = await requireSession();
      const mercadoPago = await loadMercadoPagoConfig(session);
      if (!mercadoPago.terminalId) {
        throw new Error("Elegí la terminal Point en Configuración.");
      }
      const config = await loadArcaConfig(session);
      assertClassAllowed(config, data.invoiceClass);
      resolveReceptor(data, config.cuit);

      const lines = await resolveLines(session, data.items);
      const amounts = computeInvoiceAmounts(
        lines,
        data.invoiceClass,
        data.globalDiscountPercent,
      );
      if (amounts.totalCents <= 0) {
        throw new Error("El total con descuentos debe ser mayor a cero.");
      }

      // One reference per attempt: a charge that failed on the device is
      // retried as a new order, while the factura keeps its operationId.
      const reference = crypto.randomUUID();
      const order = await createPointClient({
        accessToken: mercadoPago.accessToken,
      }).createOrder({
        reference,
        amountCents: amounts.totalCents,
        terminalId: mercadoPago.terminalId,
        printOnTerminal: mercadoPago.printOnTerminal,
        expiration: ORDER_EXPIRATION,
        description: "Venta en caja",
      });

      return (await callConvex(session.convex, (convex) =>
        convex.mutation(api.terminalPayments.create, {
          reference,
          operationId: data.operationId,
          orderId: order.id,
          terminalId: mercadoPago.terminalId!,
          amountCents: amounts.totalCents,
          status: mapOrderStatus(order.status),
          statusDetail: order.status_detail,
          expiresAt: Date.now() + ORDER_EXPIRATION_MS,
          request: {
            lines,
            invoiceClass: data.invoiceClass,
            globalDiscountPercent: data.globalDiscountPercent,
            receptorCuit: data.receptorCuit,
            receptorCondicionIVAId: data.receptorCondicionIVAId,
            receptorDoc: data.receptorDoc,
          },
        }),
      )) as TerminalPaymentRow;
    }),
  );

export interface TerminalSyncResult {
  payment: TerminalPaymentRow;
  /** The factura emitted (or replayed) by this call, once the charge is paid. */
  invoice?: CreateInvoiceResult;
}

const referenceSchema = z.object({ reference: z.string().uuid() });

/** A charge the register still has to follow. */
function isOpen(row: TerminalPaymentRow): boolean {
  return (
    row.status === "pending" ||
    row.status === "action_required" ||
    (row.status === "approved" && row.invoiceStatus !== "approved")
  );
}

/**
 * Re-reads the charge from Mercado Pago and, once approved, emits its
 * factura under the operationId claim (so a webhook-triggered call and a
 * poll can never emit twice). Emission failures are stored on the row
 * instead of thrown: the card was already charged, and the cashier retries
 * from the panel or the unfinished list.
 */
export const syncTerminalPayment = createServerFn({ method: "POST" })
  .validator(referenceSchema)
  .handler(({ data }): Promise<TerminalSyncResult> =>
    withErrorDetail("Estado del cobro", async () => {
      const session = await requireSession();
      let payment = (await callConvex(session.convex, (convex) =>
        convex.query(api.terminalPayments.getByReference, {
          reference: data.reference,
        }),
      )) as TerminalPaymentRow | null;
      if (!payment) throw new Error("No se encontró el cobro.");
      if (!isOpen(payment)) return { payment };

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

      const { request, operationId } = payment;
      try {
        const { result, invoiceId } = await withInvoiceOperation(
          session,
          operationId,
          (markAuthorized) =>
            emitInvoice(
              session,
              request.lines,
              request,
              operationId,
              markAuthorized,
              payment!.payment,
            ),
        );
        payment = (await callConvex(session.convex, (convex) =>
          convex.mutation(api.terminalPayments.linkInvoice, {
            reference: data.reference,
            invoiceId,
            invoiceStatus: result.status,
          }),
        )) as TerminalPaymentRow;
        return { payment, invoice: result };
      } catch (error) {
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
