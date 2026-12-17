import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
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
  return Effect.runPromise(
    Effect.tryPromise({ try: () => promise, catch: (error) => error }).pipe(
      Effect.timeoutOrElse({ duration: ms, orElse: () => Effect.fail(new Error(message)) }),
    ),
  );
}

/**
 * How long the register waits for a request that never talks to ARCA (a
 * ticket, a return without nota de crédito). The server answers these in
 * well under a second, so past this the link is dead, not slow.
 */
export const SALE_DEADLINE_MS = 10_000;

/**
 * The same for a request that goes through ARCA (a factura, a nota de
 * crédito), which on a bad day takes many seconds to answer while still
 * working. Giving up on it early would leave the cashier guessing about a
 * factura that was about to land.
 */
export const FISCAL_DEADLINE_MS = 30_000;

/**
 * The request went out (or was about to) and the link died before the
 * answer came back, so the register cannot tell whether the server recorded
 * it. Repeating it as it was sent is safe: every billing call carries an
 * idempotency key, and the server replays what it already recorded.
 */
export class UnconfirmedRequestError extends Error {
  constructor() {
    super("Sin conexión con el servidor.");
    this.name = "UnconfirmedRequestError";
  }
}

/** The requests in flight, and the way to give up on all of them at once. */
export interface RequestGate {
  /**
   * Runs `start` and settles with it, unless it takes longer than `ms` or
   * the gate is cut first; then it rejects with an
   * {@link UnconfirmedRequestError} and the late answer is dropped.
   */
  send<T>(start: () => Promise<T>, ms: number): Promise<T>;
  /** Gives up on every request in flight: the link is known to be down. */
  cut(): void;
}

export function createRequestGate(): RequestGate {
  // Each group of requests shares one signal. Racing it releases the
  // waiter on completion or timeout, even if the underlying call hangs.
  let cut = Deferred.makeUnsafe<never, UnconfirmedRequestError>();
  return {
    send(start, ms) {
      return Effect.runPromise(
        // Register the disconnect listener before start can cut the link or throw.
        Effect.tryPromise({ try: () => Promise.resolve().then(start), catch: (error) => error }).pipe(
          Effect.raceFirst(Deferred.await(cut)),
          Effect.timeoutOrElse({
            duration: ms,
            orElse: () => Effect.fail(new UnconfirmedRequestError()),
          }),
        ),
      );
    },
    cut() {
      const pending = cut;
      cut = Deferred.makeUnsafe<never, UnconfirmedRequestError>();
      Effect.runSync(Deferred.fail(pending, new UnconfirmedRequestError()));
    },
  };
}

/**
 * Bounds what the cashier waits on when billing. The register locks the
 * cart while a request is in flight, and `fetch` has no deadline of its
 * own: behind a router that lost its uplink the request would hang, and
 * the register with it, until the browser gave up minutes later. A request
 * sent through here fails as soon as the link is known to be down (see
 * {@link useServerConnection}), or after its deadline at the latest, and
 * is not sent at all while the link is already down.
 */
export function useServerRequest(): {
  offline: boolean;
  send: RequestGate["send"];
} {
  const { offline } = useServerConnection();
  const gate = useRef<RequestGate>(undefined);
  gate.current ??= createRequestGate();
  const offlineNow = useRef(offline);
  offlineNow.current = offline;
  useEffect(() => {
    if (offline) gate.current?.cut();
  }, [offline]);
  const send = useCallback<RequestGate["send"]>((start, ms) => {
    if (offlineNow.current) return Promise.reject(new UnconfirmedRequestError());
    return gate.current!.send(start, ms);
  }, []);
  return { offline, send };
}

/**
 * Whether `fetch` failed on the network (no network, DNS, a dropped
 * connection): browsers report these as a TypeError with a message that
 * varies by engine ("Failed to fetch", "Load failed", "NetworkError…"). The
 * request may still have reached the server: a link that drops while the
 * answer is on its way back fails the same way.
 */
export function isNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    /fetch|network|load failed/i.test(error.message)
  );
}

/** Whether the call failed on the link rather than on the server. */
export function isConnectionError(error: unknown): boolean {
  return error instanceof UnconfirmedRequestError || isNetworkError(error);
}

/**
 * What to show the cashier when a server call fails: a plain "no
 * connection" line for a failure of the link, and the server's own message
 * otherwise. It promises nothing about what is on the screen, because
 * nothing on it is stored anywhere; the register adds its own advice about
 * the cart (see {@link UNCONFIRMED_SALE_ADVICE}).
 */
export function requestErrorMessage(error: unknown): string {
  if (isConnectionError(error)) {
    return "Sin conexión con el servidor. Volvé a intentar cuando vuelva la conexión.";
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Shown under a billing request that failed on the link. The cart lives in
 * the page and nowhere else, so the cashier is told not to reload; and the
 * server may have recorded the sale before the link died, which a retry of
 * the same cart replays but a retry of an edited cart (a new idempotency
 * key) would record twice.
 */
export const UNCONFIRMED_SALE_ADVICE =
  "Los productos siguen en pantalla pero no están guardados: no recargues la página. Reintentar este mismo ticket es seguro, la venta no se duplica. Si lo vas a cambiar, revisá antes en Últimos tickets si la venta llegó a registrarse.";
