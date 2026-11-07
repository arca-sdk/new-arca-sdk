import { auth } from "@clerk/tanstack-react-start/server";
import type { ConvexHttpClient } from "convex/browser";
import { createConvexClient } from "./convex";

/** The authenticated staff member plus a Convex client bound to their identity. */
export interface StaffSession {
  /** Clerk user id. */
  userId: string;
  /** Active Clerk organization (the restaurant). */
  orgId: string;
  /** `org:admin` = cashier, anything else = waiter. */
  role: "cashier" | "waiter";
  convex: ConvexHttpClient;
}

/**
 * Resolves the current staff member and the token Convex will accept for them.
 *
 * With Clerk's Convex integration the session token itself carries the
 * `convex` audience and the active organization, so it is used as-is, the
 * same token `ConvexProviderWithClerk` sends from the browser.
 */
export async function requireSession(): Promise<StaffSession> {
  const session = await auth();

  if (!session.userId) {
    throw new Error("Iniciá sesión para continuar.");
  }

  if (!session.orgId) {
    throw new Error("Elegí o creá tu restaurante para continuar.");
  }

  const token = await session.getToken();

  if (!token) {
    throw new Error(
      "Clerk no devolvió un token para Convex. Revisá que la integración de Convex esté activada en el dashboard de Clerk.",
    );
  }

  return {
    userId: session.userId,
    orgId: session.orgId,
    role: session.orgRole === "org:admin" ? "cashier" : "waiter",
    convex: createConvexClient(token),
  };
}

/** Like requireSession, but only lets the cashier through. */
export async function requireCashierSession(): Promise<StaffSession> {
  const session = await requireSession();
  if (session.role !== "cashier") {
    throw new Error("Solo el cajero puede realizar esta acción.");
  }
  return session;
}
