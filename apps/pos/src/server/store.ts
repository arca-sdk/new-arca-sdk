import { UserFacingError } from "@arca-sdk/telemetry/monitoring";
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
} from "#/lib/store";
import { requireSession } from "./auth";
import { createAnonymousConvexClient } from "./convex";
import type { EncryptedValue } from "./sealed-value";
import { cartAuthorization, sealStoreSecret } from "./store-credentials";
import {
  getAccount,
  isTestAccount,
  type MercadoPagoAccount,
  MercadoPagoError,
  runMercadoPago,
} from "./mercadopago";

/** Logs the full error and rethrows its cause chain, like functions.ts. */
function withErrorDetail<T>(stage: string, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    console.error(`[${stage}]`, error);
    throw new Error(`${stage}: ${describeErrorChain(error)}`, { cause: error });
  });
}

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
    if (error instanceof ConvexError) throw new UserFacingError(String(error.data));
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
    if (error instanceof ConvexError) throw new UserFacingError(String(error.data));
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
      let mercadoPagoAccount: { id: string; nickname?: string; test: boolean } | undefined;
      if (data.mercadoPagoAccessToken !== undefined) {
        if (!MERCADO_PAGO_TOKEN_PATTERN.test(data.mercadoPagoAccessToken)) {
          throw new Error("El access token de Mercado Pago empieza con APP_USR-.");
        }
        let account: MercadoPagoAccount;
        try {
          account = await runMercadoPago(getAccount(data.mercadoPagoAccessToken));
        } catch (error) {
          throw new Error(
            error instanceof MercadoPagoError && error.status === 401
              ? "Mercado Pago rechazó el access token. Copialo de nuevo desde Tus integraciones → Credenciales."
              : `No se pudo verificar el access token con Mercado Pago: ${describeErrorChain(error)}`,
            { cause: error },
          );
        }
        if (account.site_id && account.site_id !== "MLA") {
          throw new Error("La tienda necesita una cuenta de Mercado Pago de Argentina.");
        }
        mercadoPagoAccount = {
          id: String(account.id),
          nickname: account.nickname || undefined,
          test: isTestAccount(data.mercadoPagoAccessToken, account),
        };
        accessToken = sealStoreSecret(
          storeServerSecret(),
          session.orgId,
          "token",
          data.mercadoPagoAccessToken,
        );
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
                : sealStoreSecret(
                    storeServerSecret(),
                    session.orgId,
                    "webhook",
                    data.mercadoPagoWebhookSecret,
                  ),
        }),
      );
      return { ok: true as const };
    }),
  );

const checkoutSchema = z.object({
  /** The store's address, or its domain when the buyer is on it. */
  slug: z.string().trim().min(1).max(253),
  /** An unguessable buyer link, also used to recover a lost response. */
  token: z.string().regex(/^[a-f0-9]{64}$/),
  quotedTotalCents: z.number().int().positive(),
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

/**
 * Save first. The private order page opens Mercado Pago, so even a failed
 * checkout (or the Back button) always leaves the buyer a way to retry.
 * Only this server can vouch for the IP used to limit reservations.
 */
export const createStoreCheckout = createServerFn({ method: "POST" })
  .validator(checkoutSchema)
  .handler(({ data }) =>
    buyerFacing("No pudimos guardar el pedido. Probá de nuevo en unos minutos.", () =>
      createAnonymousConvexClient().action(api.storePayments.place, {
        ...data,
        authorization: cartAuthorization(storeServerSecret()),
        origin: getRequestUrl().origin,
        clientKey: getRequestIP({ xForwardedFor: true }) ?? "unknown",
      }),
    ),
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
