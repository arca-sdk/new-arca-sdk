import type { AnyRouter } from "@tanstack/react-router";
import type { PostHog, PostHogConfig } from "posthog-js/dist/module.slim";
import { APP_VERSION } from "@arca-sdk/ui/lib/app-update";
import type { App } from "./app";
import { whenIdle } from "./idle";

interface AnalyticsEnv {
  VITE_POSTHOG_KEY?: string;
  VITE_POSTHOG_HOST?: string;
}

// Only fixed event names. Never pass a sale, invoice, payer or cart to PostHog.
type BusinessEvent =
  | "invoice_approved"
  | "invoice_pending"
  | "invoice_rejected"
  | "ticket_created"
  | "table_settled"
  | "store_product_added"
  | "store_order_placed"
  | "store_checkout_opened";

type EventName = "$pageview" | BusinessEvent;
let record: ((event: EventName) => void) | undefined;

export function track(event: BusinessEvent) {
  record?.(event);
}

// Keep SDK transport/session fields and the masked click and replay payloads.
// Excludes automatic URL, referrer, title, campaign and session entry fields.
const allowedProperties = new Set([
  "token",
  "distinct_id",
  "$device_id",
  "$is_identified",
  "$process_person_profile",
  "$session_id",
  "$window_id",
  "$pageview_id",
  "$lib",
  "$lib_version",
  "$config_defaults",
  "$browser",
  "$browser_version",
  "$device_type",
  "$os",
  "$os_version",
  "$geoip_disable",
  "$event_type",
  "$elements",
  "$elements_chain",
  "$ce_version",
  "$snapshot_bytes",
  "$snapshot_data",
  "$snapshot_host",
]);

function options(app: App, store: boolean, currentRoute: () => string): Partial<PostHogConfig> {
  return {
    defaults: "2026-08-30",
    person_profiles: "never",
    persistence: "localStorage",
    cross_subdomain_cookie: false,
    persistence_name: `arca_${app}_${store ? "store" : "staff"}`,
    capture_exceptions: false,
    capture_pageview: false,
    capture_pageleave: false,
    save_referrer: false,
    save_campaign_params: false,
    disable_capture_url_hashes: true,
    autocapture: store ? { dom_event_allowlist: ["click"] } : false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_performance: false,
    mask_all_element_attributes: true,
    mask_all_text: true,
    disable_session_recording: !store,
    enable_recording_console_log: false,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "*",
      // Keep layout and styling, hide attributes such as checkout links.
      maskAttributeFn: (name, value) => (name === "class" ? value : ""),
      recordHeaders: false,
      recordBody: false,
      // The recorder also calls this with just { name } for page URLs.
      maskCapturedNetworkRequestFn: (request) =>
        Object.keys(request).length === 1 && currentRoute()
          ? { ...request, name: window.location.origin + currentRoute() }
          : null,
    },
    before_send(event) {
      if (!event) return null;
      const route = currentRoute();
      if (!route) return null;
      if (
        event.event.startsWith("$") &&
        event.event !== "$pageview" &&
        !(store && (event.event === "$autocapture" || event.event === "$snapshot"))
      ) {
        return null;
      }
      const props = event.properties;
      const path = props.route ?? route;
      delete event.$set;
      delete event.$set_once;
      for (const key of Object.keys(props)) {
        if (!allowedProperties.has(key)) delete props[key];
      }
      props.app = app;
      props.version = APP_VERSION;
      props.environment = import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE;
      props.route = path;
      props.$current_url = window.location.origin + path;
      props.$pathname = path;
      return event;
    },
  };
}

/** One browser router. A store on its own domain still matches /store/$slug/... */
export function startPostHog(router: AnyRouter, app: App, env: AnalyticsEnv) {
  const key = env.VITE_POSTHOG_KEY;
  if (!key || router.isServer) return;

  let route = "";
  let lastPath: string | undefined;
  let store: boolean | undefined;
  let client: PostHog | undefined;
  const waiting: [EventName, string][] = [];

  function send(event: EventName, path: string) {
    if (!client) {
      if (waiting.length < 10) waiting.push([event, path]);
      return;
    }
    // A checkout can leave for Mercado Pago in this same turn.
    try {
      client.capture(event, { route: path }, { send_instantly: event !== "$pageview" });
    } catch {
      // A failed capture must never interrupt checkout or printing.
    }
  }

  function stop() {
    route = "";
    record = undefined;
    waiting.length = 0;
    if (store) client?.stopSessionRecording();
    store = undefined;
    void client?.shutdown().catch(() => {});
    client = undefined;
  }

  const start = (publicStore: boolean) => {
    store = publicStore;
    record = (event) => send(event, route);
    const owner = record;
    whenIdle(async () => {
      if (record !== owner) return;
      try {
        const { PostHog } = await import("posthog-js/dist/module.slim");
        const extensionClasses = publicStore ? (await import("./store-extensions")).extensions : {};
        if (record !== owner) return;
        client = new PostHog().init(key, {
          ...options(app, publicStore, () => (record === owner ? route : "")),
          api_host: env.VITE_POSTHOG_HOST || "https://us.i.posthog.com",
          extensionClasses,
        });
        for (const [event, path] of waiting.splice(0)) send(event, path);
      } catch {
        // Analytics may be blocked. Don't retain events that cannot be sent.
        if (record === owner) stop();
      }
    });
  };

  const matchedRoute = () => router.state.matches.at(-1)?.fullPath ?? "";
  const isStore = (path: string) => app === "pos" && path.startsWith("/store/");
  // Stop the recorder before React mounts staff content. An idle callback
  // from the previous page must also be unable to start one afterwards.
  router.subscribe("onBeforeRouteMount", () => {
    if (store !== undefined && store !== isStore(matchedRoute())) stop();
  });
  router.subscribe("onRendered", ({ toLocation }) => {
    const path = matchedRoute();
    if (!path || (lastPath === toLocation.pathname && path === route)) return;
    lastPath = toLocation.pathname;
    if (store !== undefined && store !== isStore(path)) stop();
    route = path;
    if (store === undefined) start(isStore(path));
    record?.("$pageview");
  });
}
