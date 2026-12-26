/** Only the identity fields returned by the server guard. Web has no org scope. */
export interface RouteSession {
  userId: string | null;
  sessionId: string | null;
  orgId?: string | null;
  orgRole?: string | null;
}

export interface ClerkState {
  isLoaded: boolean;
  isSignedIn?: boolean;
  userId?: string | null;
  sessionId?: string | null;
  orgId?: string | null;
  orgRole?: string | null;
}

export interface ConvexState {
  isLoading: boolean;
  isAuthenticated: boolean;
  isRefreshing: boolean;
}

function matches(expected: RouteSession, actual: ClerkState | RouteSession) {
  return (
    expected.userId === actual.userId &&
    expected.sessionId === actual.sessionId &&
    (expected.orgId === undefined ||
      (expected.orgId === actual.orgId &&
        expected.orgRole === (actual.orgRole ?? null)))
  );
}

/**
 * A router's query cache belongs to the first staff session that mounted
 * it. Keep the owner when leaving the layout, but only reuse the route
 * decision while that layout has matching, live Clerk and Convex sessions.
 * Server requests never mount a layout effect and always use the guard.
 */
const owners = new WeakMap<object, RouteSession>();
const active = new WeakMap<object, RouteSession>();

export function navigationSession(client: object): RouteSession | undefined {
  return active.get(client);
}

export function sessionStatus(
  client: object,
  expected: RouteSession,
  clerk: ClerkState,
  convex: ConvexState,
) {
  const owner = owners.get(client);
  if (owner && !matches(owner, expected)) return "changed";
  if (!clerk.isLoaded) return "pending";
  if (
    !clerk.isSignedIn ||
    !expected.userId ||
    !expected.sessionId ||
    !matches(expected, clerk)
  ) {
    return "changed";
  }
  // Convex keeps isAuthenticated true while replacing a rejected token.
  // Keep the screen mounted but recheck access on the next navigation.
  if (convex.isLoading || convex.isRefreshing) return "pending";
  return convex.isAuthenticated ? "ready" : "rejected";
}

/** Called on commit, never during a preload or an abandoned render. */
export function mountSession(
  client: object,
  session: RouteSession,
  status: ReturnType<typeof sessionStatus>,
) {
  if (!owners.has(client)) owners.set(client, session);
  if (status !== "ready") return;
  active.set(client, session);
  return () => {
    if (active.get(client) === session) active.delete(client);
  };
}
