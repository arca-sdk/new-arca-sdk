import { httpRouter } from "convex/server";
import {
  isValidRebillSignature,
  readRebillNotification,
} from "../src/lib/rebill-webhook";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";

/** Convex exposes deployment env vars on `process.env`, without Node's types. */
declare const process: { env: Record<string, string | undefined> };

const http = httpRouter();

/**
 * Rebill's notifications land here (URL: <CONVEX_SITE_URL>/webhooks/rebill).
 * The delivery is authenticated with the HMAC in x-rebill-signature against
 * REBILL_WEBHOOK_SECRET (set with `npx convex env set`), computed over the
 * body exactly as it arrived, so it is read as text before it is parsed.
 *
 * Rebill expects a 2xx within 9 s and retries otherwise, so the handler only
 * records the delivery; billing.syncSubscription does the slow part.
 */
http.route({
  path: "/webhooks/rebill",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.REBILL_WEBHOOK_SECRET;
    if (!secret) {
      console.error(
        "REBILL_WEBHOOK_SECRET no está configurada en Convex; notificación descartada.",
      );
      return new Response("Webhook secret not configured", { status: 500 });
    }
    const rawBody = await request.text();
    const signature = request.headers.get("x-rebill-signature");
    if (!(await isValidRebillSignature(rawBody, signature, secret))) {
      console.warn("Webhook de Rebill rechazado: firma inválida.");
      return new Response("Invalid signature", { status: 401 });
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    const notification = readRebillNotification(body);
    if (!notification) {
      return new Response("Not a Rebill notification", { status: 400 });
    }
    await ctx.runMutation(internal.billing.receiveNotification, notification);
    return new Response(null, { status: 200 });
  }),
});

export default http;
