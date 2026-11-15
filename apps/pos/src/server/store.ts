import { randomBytes } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { getRequestIP, getRequestUrl } from "@tanstack/react-start/server";
import { del } from "@vercel/blob";
import { ConvexError } from "convex/values";
import { z } from "zod";
import { describeErrorChain } from "@arca-sdk/core";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { env } from "#/env";
import {
  CHECKOUT_NOTE_MAX_LENGTH,
  isImageOfProduct,
  isOwnProductImage,
  MAX_LINE_QUANTITY,
  MAX_ORDER_LINES,
  orderPageUrl,
  STORE_ORDER_TTL_MS,
  webhookPath,
} from "#/lib/store";
import { requireSession } from "./auth";
import { createAnonymousConvexClient } from "./convex";
import { decrypt, encrypt, type EncryptedValue } from "./crypto";
import {
  createPreference,
  getAccount,
  getPayment,
  isTestAccount,
  type MercadoPagoAccount,
  MercadoPagoError,
  paymentsToRecord,
  type RawPayment,
  refundPayment,
  searchOrderPayments,
  storePayment,
} from "./mercadopago";

/*
 * The online store's server functions. The buyer-facing ones (checkout,
 * payment sync) run without a Clerk session and reach Convex through the
 * functions guarded by STORE_SERVER_SECRET; the business-facing ones run
 * as the signed-in user, like the rest of the POS.
 */

/** Logs the full error and rethrows its cause chain, like functions.ts. */
function withErrorDetail<T>(stage: string, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    console.error(`[${stage}]`, error);
    throw new Error(`${stage}: ${describeErrorChain(error)}`, { cause: error });
  });
}

/** A failure whose message is meant for the buyer as it is. */
class BuyerError extends Error {}

/**
 * For the functions a buyer calls: what the buyer can act on (a sold-out
 * product, a closed store, from Convex as a ConvexError) is shown as it
 * is; anything else is logged and becomes `fallback`, so a buyer never
 * reads a deployment URL or a stack.
 */
async function buyerFacing<T>(fallback: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConvexError) throw new Error(String(error.data));
    if (error instanceof BuyerError) throw new Error(error.message);
    console.error(`[${fallback}]`, error);
    throw new Error(fallback, { cause: error });
  }
}

/**
 * Calls one of the store's mutations for the signed-in owner: what they
 * can fix arrives as a ConvexError (see convex/store.ts) and becomes the
 * error's message, which the page shows.
 */
async function sellerFacing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConvexError) throw new Error(String(error.data));
    throw error;
  }
}

function storeServerSecret(): string {
  if (!env.STORE_SERVER_SECRET) {
    throw new Error(
      "La tienda online no está configurada en este servidor (falta STORE_SERVER_SECRET).",
    );
  }
  return env.STORE_SERVER_SECRET;
}

const MERCADO_PAGO_TOKEN_PATTERN = /^(APP_USR|TEST)-[\w-]{10,}$/;

const saveStoreSchema = z.object({
  slug: z.string().trim(),
  name: z.string().trim(),
  enabled: z.boolean(),
  catalog: z.enum(["published", "all"]),
  checkoutNote: z.string().trim().max(CHECKOUT_NOTE_MAX_LENGTH).optional(),
  /** The store's own domain; omit to keep it, `null` to remove it. */
  domain: z.string().trim().max(300).nullable().optional(),
  /** Omit to keep the stored token. */
  mercadoPagoAccessToken: z.string().trim().min(1).optional(),
  /** Omit to keep the stored secret; `null` removes it. */
  mercadoPagoWebhookSecret: z.string().trim().min(1).nullable().optional(),
});

/**
 * Saves the store's settings. A new Mercado Pago token is tried against
 * Mercado Pago first, so a typo is caught here and not at a buyer's
 * checkout, and the account it answers with is recorded, test or not;
 * then both secrets are encrypted, so Convex only stores ciphertext.
 */
export const saveStoreSettings = createServerFn({ method: "POST" })
  .validator(saveStoreSchema)
  .handler(({ data }) =>
    withErrorDetail("Guardado de la tienda", async () => {
      const session = await requireSession();
      let accessToken: EncryptedValue | undefined;
      let mercadoPagoAccount: { nickname?: string; test: boolean } | undefined;
      if (data.mercadoPagoAccessToken !== undefined) {
        if (!MERCADO_PAGO_TOKEN_PATTERN.test(data.mercadoPagoAccessToken)) {
          throw new Error("El access token de Mercado Pago empieza con APP_USR-.");
        }
        let account: MercadoPagoAccount;
        try {
          account = await getAccount(data.mercadoPagoAccessToken);
        } catch (error) {
          throw new Error(
            error instanceof MercadoPagoError && error.status === 401
              ? "Mercado Pago rechazó el access token. Copialo de nuevo desde Tus integraciones → Credenciales."
              : `No se pudo verificar el access token con Mercado Pago: ${describeErrorChain(error)}`,
            { cause: error },
          );
        }
        mercadoPagoAccount = {
          nickname: account.nickname || undefined,
          test: isTestAccount(data.mercadoPagoAccessToken, account),
        };
        accessToken = encrypt(data.mercadoPagoAccessToken);
      }
      await sellerFacing(() =>
        session.convex.mutation(api.store.saveStore, {
          slug: data.slug,
          name: data.name,
          enabled: data.enabled,
          catalog: data.catalog,
          checkoutNote: data.checkoutNote || undefined,
          domain: data.domain,
          mercadoPagoAccessToken: accessToken,
          mercadoPagoAccount,
          mercadoPagoWebhookSecret:
            data.mercadoPagoWebhookSecret === undefined
              ? undefined
              : data.mercadoPagoWebhookSecret === null
                ? null
                : encrypt(data.mercadoPagoWebhookSecret),
        }),
      );
      return { ok: true as const };
    }),
  );

const checkoutSchema = z.object({
  /** The store's address, or its domain when the buyer is on it. */
  slug: z.string().trim().min(1).max(253),
  /** One per checkout attempt; a retry with the same key gets the same order. */
  operationId: z.string().uuid(),
  buyer: z.object({
    name: z.string().max(200),
    email: z.string().max(200),
    phone: z.string().max(60),
  }),
  items: z
    .array(
      z.object({
        productId: z.string().min(1).max(64),
        quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
      }),
    )
    .min(1, "El carrito está vacío")
    .max(MAX_ORDER_LINES),
});

export interface CheckoutResult {
  orderId: string;
  /** The order's secret, for the buyer's link. */
  token: string;
  /** Where to pay; absent when the order no longer waits for a payment. */
  checkoutUrl?: string;
}

/**
 * Places the buyer's order and opens its payment: Convex prices the cart
 * from the catalog and stores the order, then a Checkout Pro preference is
 * created with the business's Mercado Pago token. The browser goes on to
 * `checkoutUrl`. Idempotent on `operationId`, both in Convex and at
 * Mercado Pago (the order id is the preference's idempotency key).
 */
export const createStoreCheckout = createServerFn({ method: "POST" })
  .validator(checkoutSchema)
  .handler(({ data }): Promise<CheckoutResult> =>
    buyerFacing("No pudimos iniciar el pago. Probá de nuevo en unos minutos.", async () => {
      const secret = storeServerSecret();
      const convex = createAnonymousConvexClient();
      const order = await convex.mutation(api.storeServer.createOrder, {
        secret,
        slug: data.slug,
        operationId: data.operationId,
        accessToken: randomBytes(24).toString("base64url"),
        clientKey: getRequestIP({ xForwardedFor: true }) ?? "unknown",
        buyer: data.buyer,
        items: data.items,
      });
      const result = { orderId: order._id, token: order.accessToken };
      if (order.status !== "pending") return result;
      if (order.checkoutUrl) return { ...result, checkoutUrl: order.checkoutUrl };

      const store = await convex.query(api.storeServer.storeCredentials, {
        secret,
        storeId: order.storeId,
      });
      if (!store?.accessToken) {
        throw new BuyerError("La tienda todavía no acepta pagos.");
      }
      const origin = getRequestUrl().origin;
      const secure = origin.startsWith("https://");
      const preference = await createPreference(decrypt(store.accessToken), {
        orderId: order._id,
        storeName: store.name,
        lines: order.items.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          totalCents: item.totalCents ?? item.unitPriceCents * item.quantity,
        })),
        buyer: order.buyer,
        returnUrl: orderPageUrl(origin, store.slug, order._id, order.accessToken),
        notificationUrl: secure ? `${origin}${webhookPath(store.storeId)}` : undefined,
        expiresAt: new Date(order.createdAt + STORE_ORDER_TTL_MS),
      });
      const saved = await convex.mutation(api.storeServer.setCheckout, {
        secret,
        orderId: order._id,
        preferenceId: preference.id,
        checkoutUrl: preference.checkoutUrl,
      });
      return { ...result, checkoutUrl: saved.checkoutUrl };
    }),
  );

/**
 * Asks Mercado Pago how an order's payment went and records it: what the
 * order page does when the buyer comes back, so a payment is seen even when
 * the webhook is late, lost or (on localhost) never sent. A paid order is
 * asked too: recordPayment never pays it twice, and a second payment of it
 * or a refund may only be heard of here. Only with the order's secret.
 */
export const syncStoreOrder = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().max(64), token: z.string().max(128) }))
  .handler(({ data }) =>
    buyerFacing("No pudimos consultar el pago. Probá de nuevo en unos minutos.", async () => {
      const secret = storeServerSecret();
      const convex = createAnonymousConvexClient();
      const order = await convex.query(api.storeServer.orderForSync, {
        secret,
        orderId: data.orderId,
        token: data.token,
      });
      if (!order) throw new BuyerError("No encontramos el pedido.");
      const store = await convex.query(api.storeServer.storeCredentials, {
        secret,
        storeId: order.storeId,
      });
      if (!store?.accessToken) return { status: order.status };
      const payments = paymentsToRecord(
        await searchOrderPayments(decrypt(store.accessToken), order.orderId),
      );
      let paid = false;
      for (const payment of payments) {
        const recorded = await convex.mutation(api.storeServer.recordPayment, {
          secret,
          storeId: order.storeId,
          orderReference: order.orderId,
          payment: storePayment(payment),
        });
        if (recorded.outcome === "paid") paid = true;
      }
      return { status: paid ? ("paid" as const) : order.status };
    }),
  );

const refundSchema = z.object({
  orderId: z.string().min(1).max(64),
  paymentId: z.string().min(1).max(64),
  /** Whether the units go back to stock; only for the payment that paid the order. */
  restock: z.boolean(),
  /** One per refund attempt; a retry with the same key gets the same refund. */
  operationId: z.string().uuid(),
});

/**
 * Gives a payment of an online order back to the buyer through Mercado
 * Pago, for an admin on the store page: the payment that paid the order
 * (its sale is then given back, see storeServer.recordPayment) or an
 * unmatched one, such as the second payment of a buyer who paid twice.
 * Convex checks the caller and the payment first. The payment is then read
 * back from Mercado Pago and recorded, as its webhook would, so the page
 * shows the refund at once. A refund Mercado Pago refuses only fails here
 * when the payment did not end up refunded anyway (by an earlier attempt),
 * and then this attempt's request is dropped (see store.dropRefundRequest).
 * A refund that failed some other way keeps it: it may still go through.
 */
export const refundStorePayment = createServerFn({ method: "POST" })
  .validator(refundSchema)
  .handler(({ data }) =>
    withErrorDetail("No se pudo devolver el pago", async () => {
      const session = await requireSession();
      const secret = storeServerSecret();
      const convex = createAnonymousConvexClient();
      const { storeId } = await sellerFacing(() =>
        session.convex.mutation(api.store.requestRefund, {
          orderId: data.orderId,
          paymentId: data.paymentId,
          restock: data.restock,
          operationId: data.operationId,
        }),
      );
      const dropRequest = () =>
        session.convex.mutation(api.store.dropRefundRequest, {
          orderId: data.orderId,
          operationId: data.operationId,
        });
      let accessToken: string;
      try {
        const store = await convex.query(api.storeServer.storeCredentials, {
          secret,
          storeId,
        });
        if (!store?.accessToken) {
          throw new Error("La tienda no tiene cargado el access token de Mercado Pago.");
        }
        accessToken = decrypt(store.accessToken);
      } catch (error) {
        // Mercado Pago was never asked, so the request is not one to keep.
        await dropRequest().catch((dropError: unknown) => {
          console.error("[Pedido de devolución sin borrar]", data.orderId, dropError);
        });
        throw error;
      }
      let refundError: unknown;
      try {
        await refundPayment(
          accessToken,
          data.paymentId,
          `refund-${data.paymentId}-${data.operationId}`,
        );
      } catch (error) {
        refundError = error;
      }
      // Mercado Pago answered no: nothing was refunded, so the request is
      // forgotten. Any other failure may have refunded it, or still may, so
      // the request stays for the notification.
      const dropRequestIfRefused = async () => {
        if (refundError instanceof MercadoPagoError && refundError.status < 500) {
          await dropRequest();
        }
      };
      let payment: RawPayment | null;
      try {
        // Read twice before giving up: a refund that went through but could
        // not be read back waits for its notification with the request held.
        payment = await getPayment(accessToken, data.paymentId).catch(() =>
          getPayment(accessToken, data.paymentId),
        );
      } catch (readError) {
        if (refundError === undefined) throw readError;
        await dropRequestIfRefused();
        throw refundError;
      }
      if (payment?.external_reference) {
        await convex.mutation(api.storeServer.recordPayment, {
          secret,
          storeId,
          orderReference: payment.external_reference,
          payment: storePayment(payment),
        });
      }
      if (refundError !== undefined && payment?.status !== "refunded") {
        await dropRequestIfRefused();
        throw refundError;
      }
      return { status: payment?.status };
    }),
  );

const productImageSchema = z.object({
  productId: z.string().min(1).max(64),
  image: z.object({ url: z.string().url(), pathname: z.string().max(300) }).nullable(),
});

/**
 * Sets (or removes) a product's picture after the browser uploaded it to
 * Vercel Blob, and deletes the picture it replaced. A file that cannot be
 * deleted is only logged: the product is already right.
 */
export const setProductImage = createServerFn({ method: "POST" })
  .validator(productImageSchema)
  .handler(({ data }) =>
    withErrorDetail("No se pudo guardar la imagen", async () => {
      const session = await requireSession();
      const previous = await sellerFacing(() =>
        session.convex.mutation(api.store.setProductImage, {
          productId: data.productId as Id<"products">,
          image: data.image,
        }),
      );
      if (
        previous &&
        previous.pathname !== data.image?.pathname &&
        isOwnProductImage(session.orgId, previous) &&
        isImageOfProduct(session.orgId, data.productId, previous.pathname) &&
        env.BLOB_READ_WRITE_TOKEN
      ) {
        await del(previous.url).catch((error: unknown) => {
          console.error("[Imagen anterior sin borrar]", previous.url, error);
        });
      }
      return { ok: true as const };
    }),
  );
