import { useCallback, useEffect, useMemo, useRef } from "react";

/** The first wait between two attempts; doubles up to {@link MAX_RETRY_MS}. */
export const FIRST_RETRY_MS = 1000;

/** The longest wait between two attempts while the link is down. */
export const MAX_RETRY_MS = 10_000;

/**
 * Whether a token request failed because the server could not be reached,
 * as opposed to the server refusing it. Matched by shape so this package
 * does not depend on Clerk.
 *
 * While the browser itself reports no network, every failure counts: the
 * server was not reached, so whatever was thrown is not its answer, and an
 * outage reported in a shape not listed here must not blank the page. A
 * real refusal is not lost, the first attempt after the link returns gets
 * it again.
 */
export function isOutageError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "clerk_offline" || code === "network_error") return true;
  // Wi-Fi can stay up while the router loses its uplink. With onLine still
  // true, ClerkJS wraps the fetch TypeError in a plain Error with no code.
  if (
    error instanceof Error &&
    error.message.startsWith("ClerkJS: Network error at ")
  ) {
    return true;
  }
  return (
    error instanceof TypeError &&
    /fetch|network|load failed/i.test(error.message)
  );
}

/** Resolves after `ms`, or as soon as the browser reports the link is back. */
function waitForRetry(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
  });
}

/**
 * Asks for a token until the server answers. A request that fails because
 * the server is unreachable is repeated for as long as `isSignedIn` holds;
 * any other failure is rethrown and a `null` answer is returned as is,
 * because those are the server's word (signed out, no such JWT template)
 * and repeating them changes nothing.
 */
export async function fetchTokenThroughOutage(
  fetchToken: () => Promise<string | null>,
  {
    isSignedIn,
    wait = waitForRetry,
  }: {
    isSignedIn: () => boolean;
    wait?: (ms: number) => Promise<void>;
  },
): Promise<string | null> {
  let delay = FIRST_RETRY_MS;
  for (;;) {
    try {
      return await fetchToken();
    } catch (error) {
      if (!isOutageError(error)) throw error;
    }
    await wait(delay);
    if (!isSignedIn()) return null;
    delay = Math.min(delay * 2, MAX_RETRY_MS);
  }
}

/** The part of Clerk's `useAuth` that {@link withTokenRetry} touches. */
interface AuthSource {
  isSignedIn: boolean | undefined;
  getToken: (...args: never[]) => Promise<string | null>;
}

/**
 * Wraps Clerk's `useAuth` for `ConvexProviderWithClerk` so that losing the
 * network does not sign the page out of Convex.
 *
 * Clerk's tokens live for a minute and Convex asks for a fresh one before
 * each expires. Offline, that request fails; Convex reads the failure as
 * "signed out", clears its auth and never asks again, so everything under
 * `<Authenticated>` unmounts (the register loses the ticket on screen and
 * goes blank) and stays unmounted until a reload, even once the link is
 * back. With this wrapper the request is repeated until it is answered, so
 * Convex keeps waiting instead: the page stays as it is through the outage
 * and the socket authenticates again when the network returns.
 *
 * Call it once at module scope: `ConvexProviderWithClerk` needs the same
 * hook on every render.
 */
export function withTokenRetry<TAuth extends AuthSource>(
  useAuth: () => TAuth,
): () => TAuth {
  return function useAuthWithTokenRetry() {
    const auth = useAuth();
    // Convex keeps the first `getToken` it sees for a session, so the
    // wrapper reads the current one (and the current session) through refs.
    const latest = useRef(auth);
    useEffect(() => {
      latest.current = auth;
    });
    const getToken = useCallback(
      (...args: Parameters<TAuth["getToken"]>) =>
        fetchTokenThroughOutage(() => latest.current.getToken(...args), {
          isSignedIn: () => latest.current.isSignedIn === true,
        }),
      [],
    );
    return useMemo(() => ({ ...auth, getToken }), [auth, getToken]);
  };
}
