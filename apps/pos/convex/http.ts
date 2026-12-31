import { reportFailure, reportingErrors } from "@arca-sdk/telemetry/convex";
import { httpRouter } from "convex/server";
import { isCheckoutId } from "../src/lib/store-payments";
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
 * The desktop checkout returns in a browser with no POS session. Queue a
 * lookup before leaving this endpoint, even if the customer closes the tab
 * immediately. Neither the redirect nor its parameters prove payment.
 */
http.route({
  path: "/billing/return",
  method: "GET",
  handler: httpAction(reportingErrors("pos", "rebill.return", async (ctx, request) => {
    const appUrl = process.env.APP_URL;
    if (!appUrl) return new Response(null, { status: 404 });
    const token = new URL(request.url).searchParams.get("token");
    if (token?.length === 36) {
      try {
        await ctx.runMutation(internal.billing.syncAfterCheckout, { token });
      } catch {
        // The webhook and daily pass remain independent of this redirect.
        await reportFailure("pos", "rebill.syncAfterCheckout");
      }
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: `${appUrl.replace(/\/$/, "")}/billing/return`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  })),
});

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
  handler: httpAction(reportingErrors("pos", "rebill.webhook", async (ctx, request) => {
    const secret = process.env.REBILL_WEBHOOK_SECRET;
    if (!secret) {
      console.error(
        "REBILL_WEBHOOK_SECRET no está configurada en Convex; notificación descartada.",
      );
      await reportFailure("pos", "rebill.configureWebhook");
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
  })),
});

/**
 * The signed data.id in the query is the only checkout ID we use. Never
 * accept a body claiming to have collected an amount or a payment status.
 */
http.route({
  path: "/webhooks/mercadopago",
  method: "POST",
  handler: httpAction(reportingErrors("pos", "store.webhook", async (ctx, request) => {
    const params = new URL(request.url).searchParams;
    const storeId = params.get("store");
    const id = params.get("data.id");
    const type = params.get("type");
    if (type && type !== "order") return new Response(null, { status: 200 });
    if (!storeId || !id || !isCheckoutId(id)) return new Response(null, { status: 400 });
    const signature = request.headers.get("x-signature");
    if (!signature) return new Response(null, { status: 401 });
    const status = await ctx.runAction(internal.storePayments.webhook, {
      storeId, id, signature, requestId: request.headers.get("x-request-id") ?? "",
    });
    return new Response(null, { status });
  })),
});

export default http;
