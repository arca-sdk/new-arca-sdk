import { useCallback, useSyncExternalStore } from "react";

/** Replaced at build time by the Vite preset in `@arca-sdk/config/vite`. */
declare const __APP_VERSION__: string;

/**
 * The version of the build this code belongs to (the short git commit, see
 * `resolveAppVersion` in `@arca-sdk/config/vite`). "dev" only where the
 * preset did not run, such as unit tests.
 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

/** Where each app serves {@link versionResponse}. */
export const VERSION_PATH = "/version";

/** How often a visible page asks the server which version it is running. */
export const UPDATE_POLL_MS = 60_000;

/**
 * The response of the version endpoint: the server's own {@link APP_VERSION}
 * with `no-store`, so no cache between the cashier and the server can keep
 * answering with the previous deploy.
 */
export function versionResponse(): Response {
  return Response.json(
    { version: APP_VERSION },
    { headers: { "cache-control": "no-store" } },
  );
}

/**
 * The version in a response body of {@link versionResponse}, or `null` if
 * the body is anything else (a proxy's error page, an empty object): only a
 * well-formed answer may declare the page out of date.
 */
export function parseVersion(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const version = (body as { version?: unknown }).version;
  return typeof version === "string" && version.length > 0 ? version : null;
}

/**
 * Whether the server reported a build other than the one this page was
 * built from. Ignores a failed request (offline, a deploy in progress) and
 * a malformed body: the next poll will ask again.
 */
export async function fetchUpdateAvailable(
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(VERSION_PATH, {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return false;
    const version = parseVersion(await response.json());
    return version !== null && version !== APP_VERSION;
  } catch {
    return false;
  }
}

/*
 * One poller per page, however many banners are mounted: the first
 * subscriber starts it and the last one stops it. Once an update is seen it
 * stays seen; only a reload (which loads the new build) clears it.
 */
let updateAvailable = false;
const listeners = new Set<() => void>();
let stopPolling: (() => void) | null = null;

function emit() {
  for (const listener of listeners) listener();
}

async function poll() {
  if (updateAvailable || document.visibilityState === "hidden") return;
  if (await fetchUpdateAvailable()) {
    updateAvailable = true;
    emit();
  }
}

function startPolling(): () => void {
  const timer = setInterval(() => void poll(), UPDATE_POLL_MS);
  // A tab that comes back to the front, or a link that comes back, asks
  // right away instead of waiting for the next tick.
  const onVisible = () => {
    if (document.visibilityState === "visible") void poll();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onVisible);
  void poll();
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onVisible);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stopPolling ??= startPolling();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopPolling?.();
      stopPolling = null;
    }
  };
}

/**
 * Whether a newer build than this page has been deployed, and the reload
 * that picks it up. The check runs every {@link UPDATE_POLL_MS} while the
 * tab is visible, plus whenever it becomes visible or the network returns;
 * nothing reloads on its own, because a reload drops whatever the operator
 * has half done on screen (a ticket in the register, say).
 *
 * The server snapshot is always `false`: SSR does not poll, and the page
 * hydrates before its first check lands.
 */
export function useAppUpdate(): {
  updateAvailable: boolean;
  reload: () => void;
} {
  const available = useSyncExternalStore(
    subscribe,
    () => updateAvailable,
    () => false,
  );
  const reload = useCallback(() => window.location.reload(), []);
  return { updateAvailable: available, reload };
}
