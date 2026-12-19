import { reportUnexpected } from "@arca-sdk/telemetry/monitoring";
import { createFileRoute } from "@tanstack/react-router";
import { api } from "../../convex/_generated/api";
import { env } from "#/env";
import { createAnonymousConvexClient } from "#/server/convex";
import { decrypt } from "#/server/crypto";
import {
  getPayment,
  isValidWebhookSignature,
  runMercadoPago,
  storePayment,
} from "#/server/mercadopago";

/**
 * `POST /api/mercadopago/webhook?store=<storeId>`: Mercado Pago notifies a
 * store's payments here (the preference's notification_url). The body is
 * only a hint: the payment is fetched from Mercado Pago's API with the
 * store's own token, and only what that says is recorded, so a forged
 * notification can at most make the server look a real payment up. When
 * the store has a webhook secret, a notification without a valid
 * x-signature is refused, which stops even that. Anything that is not a
 * payment of a known store is acknowledged and dropped; a failure answers
 * 500 so Mercado Pago retries.
 */
export const Route = createFileRoute("/api/mercadopago/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url);
        const body = (await request.json().catch(() => undefined)) as
          | { type?: string; topic?: string; data?: { id?: unknown } }
          | undefined;
        const storeId = url.searchParams.get("store");
        const type =
          url.searchParams.get("type") ??
          url.searchParams.get("topic") ??
          body?.type ??
          body?.topic;
        const queryId = url.searchParams.get("data.id") ?? url.searchParams.get("id");
        const paymentId =
          queryId ?? (body?.data?.id === undefined ? null : String(body.data.id));
        if (!storeId || type !== "payment" || !paymentId || !env.STORE_SERVER_SECRET) {
          return new Response("ignored", { status: 200 });
        }
        const secret = env.STORE_SERVER_SECRET;

        try {
          const convex = createAnonymousConvexClient();
          const store = await convex.query(api.storeServer.storeCredentials, {
            secret,
            storeId,
          });
          if (!store?.accessToken) return new Response("ignored", { status: 200 });
          if (
            store.webhookSecret &&
            !isValidWebhookSignature({
              xSignature: request.headers.get("x-signature"),
              xRequestId: request.headers.get("x-request-id"),
              dataId: queryId,
              secret: decrypt(store.webhookSecret),
            })
          ) {
            return new Response("invalid signature", { status: 401 });
          }
          const payment = await runMercadoPago(getPayment(decrypt(store.accessToken), paymentId));
          if (!payment?.external_reference) {
            return new Response("ignored", { status: 200 });
          }
          await convex.mutation(api.storeServer.recordPayment, {
            secret,
            storeId: store.storeId,
            orderReference: payment.external_reference,
            payment: storePayment(payment),
          });
          return new Response("ok", { status: 200 });
        } catch (error) {
          reportUnexpected(error);
          console.error("[Webhook de Mercado Pago]", error);
          return new Response("error", { status: 500 });
        }
      },
    },
  },
});
