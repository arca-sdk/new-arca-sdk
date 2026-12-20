import type { AnyRouter } from "@tanstack/react-router";
import type { PostHogConfig } from "posthog-js/dist/module.slim";
import { afterEach, expect, it, vi } from "vitest";
import { startPostHog, track } from "./posthog";

const clients = vi.hoisted(
  () =>
    [] as {
      config: Partial<PostHogConfig>;
      capture: ReturnType<typeof vi.fn>;
      stopSessionRecording: ReturnType<typeof vi.fn>;
      shutdown: ReturnType<typeof vi.fn>;
    }[],
);

vi.mock("./store-extensions", () => ({ extensions: { store: true } }));
vi.mock("posthog-js/dist/module.slim", () => ({
  PostHog: class {
    init(_key: string, config: Partial<PostHogConfig>) {
      const client = {
        config,
        capture: vi.fn(),
        stopSessionRecording: vi.fn(),
        shutdown: vi.fn(async () => {}),
      };
      clients.push(client);
      return client;
    }
  },
}));

afterEach(() => {
  clients.length = 0;
  vi.unstubAllGlobals();
});

function setup(app: "web" | "pos" | "restaurant", key = "phc_test", isServer = false) {
  const idle: (() => Promise<void>)[] = [];
  vi.stubGlobal("window", {
    location: new URL("https://example.org/order/secret?token=private"),
    document: { cookie: "" },
    localStorage: { getItem: vi.fn(() => null) },
    requestIdleCallback: (cb: () => Promise<void>) => idle.push(cb),
  });
  const handlers: Record<string, (event: { toLocation: { pathname: string } }) => void> = {};
  const match = { fullPath: "" };
  const router = {
    isServer,
    state: { matches: [match] },
    subscribe(name: string, callback: (typeof handlers)[string]) {
      handlers[name] = callback;
    },
  };
  startPostHog(router as unknown as AnyRouter, app, { VITE_POSTHOG_KEY: key });
  return {
    idle,
    visit(fullPath: string, pathname = fullPath) {
      match.fullPath = fullPath;
      const event = { toLocation: { pathname } };
      handlers.onBeforeRouteMount?.(event);
      handlers.onRendered?.(event);
    },
  };
}

function filter(config: Partial<PostHogConfig>, event: string) {
  const beforeSend = config.before_send;
  if (typeof beforeSend !== "function") throw new Error("Missing privacy filter");
  return beforeSend({
    event,
    uuid: "abc",
    $set_once: { $initial_current_url: window.location.href },
    properties: {
      token: "phc_test",
      distinct_id: "anonymous",
      $current_url: window.location.href,
      $session_entry_url: window.location.href,
      $pathname: window.location.pathname,
      title: "private",
      $referrer: "private",
      $elements_chain: "button",
    },
  });
}

it("does not schedule the SDK on the server or without a key", () => {
  for (const { idle, visit } of [setup("web", ""), setup("pos", "phc_test", true)]) {
    visit("/");
    expect(idle).toHaveLength(0);
  }
});

it.each(["web", "restaurant", "pos"] as const)(
  "records only anonymous staff pageviews and business events in %s",
  async (app) => {
    const { idle, visit } = setup(app);
    visit("/");
    visit("/");
    track("invoice_approved");
    visit("/table/$tableId", "/table/secret");
    expect(clients).toHaveLength(0);
    await idle[0]();
    const { config, capture } = clients[0];
    expect(config).toMatchObject({
      person_profiles: "never",
      autocapture: false,
      capture_pageview: false,
      disable_session_recording: true,
    });
    expect(config.extensionClasses).toEqual({});
    expect(capture.mock.calls).toEqual([
      ["$pageview", { route: "/" }, { send_instantly: false }],
      ["invoice_approved", { route: "/" }, { send_instantly: true }],
      ["$pageview", { route: "/table/$tableId" }, { send_instantly: false }],
    ]);
    expect(filter(config, "$snapshot")).toBeNull();
    expect(filter(config, "$autocapture")).toBeNull();
    const event = filter(config, "$pageview");
    expect(event?.properties).toMatchObject({
      app,
      token: "phc_test",
      $pathname: "/table/$tableId",
    });
    expect(JSON.stringify(event)).not.toMatch(/private|secret/);
    capture.mockImplementation(() => {
      throw new Error("Blocked");
    });
    expect(() => track("ticket_created")).not.toThrow();
  },
);

it("masks store clicks and replay, and blocks the old recorder when staff pages mount", async () => {
  const { idle, visit } = setup("pos");
  const route = "/store/$slug/order/$orderId";
  visit(route, "/order/secret");
  await idle[0]();
  const store = clients[0];
  expect(store.config).toMatchObject({
    autocapture: { dom_event_allowlist: ["click"] },
    mask_all_element_attributes: true,
    mask_all_text: true,
    extensionClasses: { store: true },
    disable_session_recording: false,
    session_recording: { maskTextSelector: "*", maskAllInputs: true, recordBody: false },
  });
  const recording = store.config.session_recording!;
  expect(recording.maskAttributeFn?.("href", window.location.href)).toBe("");
  const mask = recording.maskCapturedNetworkRequestFn!;
  // PostHog calls this same hook with just a name for replay metadata.
  const page = { name: window.location.href } as Parameters<typeof mask>[0];
  expect(mask(page)?.name).toEqual(window.location.origin + route);
  expect(mask({ ...page, method: "POST" })).toBeNull();
  expect(filter(store.config, "$autocapture")?.properties).toMatchObject({
    $elements_chain: "button",
    $pathname: route,
    app: "pos",
  });
  expect(JSON.stringify(filter(store.config, "$snapshot"))).not.toMatch(/private|secret/);
  visit("/settings");
  expect(store.stopSessionRecording).toHaveBeenCalledOnce();
  expect(store.shutdown).toHaveBeenCalledOnce();
  expect(filter(store.config, "$snapshot")).toBeNull();
  await idle[1]();
  expect(clients[1].config.disable_session_recording).toBe(true);
  expect(clients[1].config.persistence_name).not.toBe(store.config.persistence_name);
  visit("/store/$slug/");
  await idle[2]();
  expect(clients[2].config.disable_session_recording).toBe(false);
  expect(filter(store.config, "$snapshot")).toBeNull();
});

it.each(["/store/$slug/cart", "/store/$slug/order/$orderId"])(
  "sends checkout before leaving %s even when the SDK is still loading",
  async (route) => {
    const { idle, visit } = setup("pos");
    const send = vi.fn().mockRejectedValue(new Error("Blocked"));
    vi.stubGlobal("fetch", send);
    visit(route, "/order/secret");
    if (route.endsWith("/cart")) track("store_order_placed");
    track("store_checkout_opened");
    expect(send).toHaveBeenCalledOnce();
    const [url, request] = send.mock.calls[0];
    expect(url).toBe("https://us.i.posthog.com/batch/");
    expect(request).toMatchObject({
      keepalive: true,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    expect(request.body).not.toMatch(/private|secret/);
    const { batch } = JSON.parse(request.body);
    expect(batch.at(-1)).toMatchObject({
      event: "store_checkout_opened",
      properties: { route, $process_person_profile: false },
    });
    await idle[0]();
    expect(clients[0].capture).not.toHaveBeenCalled();
    track("store_checkout_opened");
    expect(clients[0].capture).toHaveBeenCalledWith(
      "store_checkout_opened",
      { route },
      { send_instantly: true, transport: "sendBeacon" },
    );
  },
);

it("respects a stored PostHog opt-out during early checkout", async () => {
  const { idle, visit } = setup("pos");
  vi.stubGlobal("fetch", vi.fn());
  vi.mocked(window.localStorage.getItem).mockReturnValue("0");
  visit("/store/$slug/cart");
  track("store_checkout_opened");
  expect(fetch).not.toHaveBeenCalled();
  await idle[0]();
  expect(clients[0].capture).not.toHaveBeenCalled();
});

it("cancels queued store setup if navigation beats the idle callback", async () => {
  const { idle, visit } = setup("pos");
  visit("/store/$slug/cart");
  track("store_order_placed");
  visit("/");
  for (const start of idle) await start();
  expect(clients).toHaveLength(1);
  expect(clients[0].config.disable_session_recording).toBe(true);
  expect(clients[0].capture).toHaveBeenCalledOnce();
});
