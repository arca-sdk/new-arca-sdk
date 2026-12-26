import { describe, expect, it } from "vitest";
import {
  mountSession,
  navigationSession,
  sessionStatus,
  type ClerkState,
} from "./route-session.ts";

const session = {
  userId: "cashier",
  sessionId: "first",
  orgId: "shop",
  orgRole: "org:admin",
};
const clerk = { ...session, isLoaded: true, isSignedIn: true };
const convex = { isLoading: false, isAuthenticated: true, isRefreshing: false };

describe("staff navigation", () => {
  it("reuses a committed decision only on the active router", () => {
    const client = {};
    expect(navigationSession(client)).toBeUndefined();
    const status = sessionStatus(client, session, clerk, convex);
    expect(status).toBe("ready");
    const unmount = mountSession(client, session, status);
    expect(navigationSession(client)).toEqual(session);
    expect(navigationSession({})).toBeUndefined();
    unmount!();
    expect(navigationSession(client)).toBeUndefined();
  });

  it("leaves the guard in charge during login, refresh and rejection", () => {
    const client = {};
    expect(sessionStatus(client, session, { isLoaded: false }, convex)).toBe("pending");
    const refreshing = sessionStatus(client, session, clerk, {
      ...convex,
      isRefreshing: true,
    });
    expect(refreshing).toBe("pending");
    mountSession(client, session, refreshing);
    expect(navigationSession(client)).toBeUndefined();
    for (const isLoading of [true, false]) {
      const status = sessionStatus(client, session, clerk, {
        ...convex,
        isLoading,
        isAuthenticated: false,
      });
      expect(status).toBe(isLoading ? "pending" : "rejected");
      mountSession(client, session, status);
      expect(navigationSession(client)).toBeUndefined();
    }
  });

  it.each<Partial<ClerkState>>([
    { isSignedIn: false },
    { userId: "another" },
    { sessionId: "second" },
    { orgId: "another-shop" },
    { orgId: null },
    { orgRole: "org:member" },
  ])("rejects changes to the live identity %o", (change) => {
    expect(sessionStatus({}, session, { ...clerk, ...change }, convex)).toBe("changed");
  });

  it("requires a new cache after a switch, even if both sources now agree", () => {
    const client = {};
    mountSession(client, session, "ready")!();
    const other = { ...session, orgId: "other" };
    const switched = { ...clerk, ...other };
    expect(sessionStatus(client, other, switched, convex)).toBe("changed");
    expect(sessionStatus({}, other, switched, convex)).toBe("ready");
  });

  it("checks the user and session for a web account with no organization", () => {
    const web = { userId: session.userId, sessionId: session.sessionId };
    expect(sessionStatus({}, web, clerk, convex)).toBe("ready");
    const changed = { ...clerk, sessionId: "another" };
    expect(sessionStatus({}, web, changed, convex)).toBe("changed");
  });
});
