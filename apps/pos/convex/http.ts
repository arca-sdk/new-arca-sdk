import { httpRouter } from "convex/server";
import { readOrderWebhook } from "@arca-sdk/payments/lib/mercadopago-webhook";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";

/** Convex exposes deployment env vars on `process.env`, without Node's types. */
declare const process: { env: Record<string, string | undefined> };

const http = httpRouter();

/**
 * Mercado Pago's `orders` topic lands here (URL: <CONVEX_SITE_URL>/webhooks/
 * mercadopago). The delivery is authenticated with the HMAC in x-signature
 * against MERCADOPAGO_WEBHOOK_SECRET (set with `npx convex env set`), then
 * the matching terminalPayments row is updated so the register, subscribed
 * to it, reacts at once. The row only stores the status; the factura is
 * emitted by the Start server, which holds the merchant's decrypted token
 * and the ARCA credentials.
 *
 * Mercado Pago expects a 2xx within 22 s and retries otherwise, so the
 * handler does nothing slow.
 */
http.route({
  path: "/webhooks/mercadopago",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
    if (!secret) {
      console.error(
        "MERCADOPAGO_WEBHOOK_SECRET no está configurada en Convex; notificación descartada.",
      );
      return new Response("Webhook secret not configured", { status: 500 });
    }
    const read = await readOrderWebhook(request, secret);
    if (!read.ok) {
      console.warn(`Webhook de Mercado Pago rechazado: ${read.reason}`);
      return new Response(read.reason, { status: read.status });
    }
    // Other topics (payment, …) are acknowledged so they are not retried.
    if (!read.notification) return new Response(null, { status: 200 });

    const { orderId, status, statusDetail, payment } = read.notification;
    const matched = await ctx.runMutation(
      internal.terminalPayments.applyWebhook,
      { orderId, status, statusDetail, payment },
    );
    if (!matched) {
      console.warn(`Webhook de Mercado Pago para una orden desconocida: ${orderId}`);
    }
    return new Response(null, { status: 200 });
  }),
});

export default http;
