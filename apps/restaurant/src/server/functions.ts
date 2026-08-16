import { createServerFn } from "@tanstack/react-start";
import { auth } from "@clerk/tanstack-react-start/server";

export interface AuthState {
  userId: string | null;
  /** The active Clerk organization (the restaurant); null until one is chosen. */
  orgId: string | null;
  /** `org:admin` = cashier, other members = waiter; null when signed out / no org. */
  role: "cashier" | "waiter" | null;
}

/**
 * The auth + membership state, read on the server so route guards run before
 * any SSR render of the app shell (see routes/_authed.tsx).
 */
export const getAuthState = createServerFn({ method: "GET" }).handler(
  async (): Promise<AuthState> => {
    const session = await auth();
    if (!session.userId) {
      return { userId: null, orgId: null, role: null };
    }
    return {
      userId: session.userId,
      orgId: session.orgId ?? null,
      role: session.orgId
        ? session.orgRole === "org:admin"
          ? "cashier"
          : "waiter"
        : null,
    };
  },
);
