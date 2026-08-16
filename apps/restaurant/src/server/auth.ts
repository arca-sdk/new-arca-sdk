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
 * Resolves the current staff member and mints a Convex-audience JWT for them.
 *
 * Mirrors what `ConvexProviderWithClerk` does in the browser: the `convex`
 * JWT template is requested, which must include the org_id/org_role claims
 * (see .env.example) so Convex functions know the caller's restaurant.
 */
export async function requireSession(): Promise<StaffSession> {
  const session = await auth();

  if (!session.userId) {
    throw new Error("Iniciá sesión para continuar.");
  }

  if (!session.orgId) {
    throw new Error(
      "Sin organización activa. Elegí o creá un restaurante para continuar.",
    );
  }

  const token = await session.getToken();

  if (!token) {
    throw new Error(
      "Clerk no devolvió un token para Convex. Revisá que exista la plantilla JWT llamada `convex` en el dashboard de Clerk.",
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
