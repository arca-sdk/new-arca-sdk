import { httpRouter } from "convex/server";
import { handleOrderWebhook } from "@arca-sdk/payments/lib/mercadopago-webhook";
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
 * to it, reacts at once (see handleOrderWebhook in @arca-sdk/payments).
 */
http.route({
  path: "/webhooks/mercadopago",
  method: "POST",
  handler: httpAction((ctx, request) =>
    handleOrderWebhook(request, {
      secret: () => process.env.MERCADOPAGO_WEBHOOK_SECRET,
      apply: ({ orderId, status, statusDetail, payment }) =>
        ctx.runMutation(internal.terminalPayments.applyWebhook, {
          orderId,
          status,
          statusDetail,
          payment,
        }),
    }),
  ),
});

export default http;
