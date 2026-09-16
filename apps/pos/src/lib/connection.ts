import { useCallback, useSyncExternalStore } from "react";
import { useConvex } from "convex/react";
import { useDebounced } from "./use-debounced.ts";

/**
 * How long the connection must look down before the register says so. A
 * token refresh or a server-side reconnect drops the WebSocket for a moment
 * and should not flash the banner.
 */
const OFFLINE_GRACE_MS = 2000;

/** Re-reads `navigator.onLine` whenever the browser reports a change. */
function subscribeOnline(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

/**
 * Whether the browser can reach the server right now, from two signals:
 * the OS network status (instant when the cable or Wi-Fi goes, blind when
 * the router loses its uplink) and the Convex WebSocket, which notices any
 * dead link but only after its own pings fail. Neither alone is enough.
 *
 * A socket that has not connected yet is only called down once it has
 * tried and failed (the client counts those attempts), so a page that is
 * still booting is not called disconnected while a link that dropped right
 * after the page loaded still is; and only after {@link OFFLINE_GRACE_MS}
 * so a reconnect does not flicker.
 *
 * Reads the socket through `useSyncExternalStore` rather than Convex's own
 * `useConvexConnectionState`, because asking the client for its state
 * instantiates the WebSocket layer, and this hook renders on the server
 * too; the server snapshot never touches the client.
 */
export function useServerConnection(): { offline: boolean } {
  const convex = useConvex();
  const browserOnline = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
  const socketDown = useSyncExternalStore(
    useCallback(
      (callback: () => void) => convex.subscribeToConnectionState(callback),
      [convex],
    ),
    () => {
      const state = convex.connectionState();
      return (
        !state.isWebSocketConnected &&
        (state.hasEverConnected || state.connectionRetries > 0)
      );
    },
    () => false,
  );
  const disconnected = !browserOnline || socketDown;
  const settled = useDebounced(disconnected, OFFLINE_GRACE_MS);
  return { offline: disconnected && settled };
}

/**
 * Rejects with `message` if `promise` has not settled within `ms`. A Convex
 * one-shot query never rejects while the socket is down — it waits, for as
 * long as it takes, and lands whenever the link comes back — so anything
 * the cashier is waiting on has to be bounded here. The late result, if it
 * ever arrives, is dropped by the caller.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Whether `fetch` failed before reaching the server (no network, DNS, a
 * dropped connection): browsers report these as a TypeError with a message
 * that varies by engine ("Failed to fetch", "Load failed", "NetworkError…").
 */
export function isNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    /fetch|network|load failed/i.test(error.message)
  );
}

/**
 * What to show the cashier when a server call fails: a plain "no
 * connection" line for a network failure — the request is safe to repeat,
 * since every billing call carries an idempotency key — and the server's
 * own message otherwise.
 */
export function requestErrorMessage(error: unknown): string {
  if (isNetworkError(error)) {
    return "Sin conexión con el servidor. El ticket queda armado: volvé a intentar cuando vuelva la conexión.";
  }
  return error instanceof Error ? error.message : String(error);
}
