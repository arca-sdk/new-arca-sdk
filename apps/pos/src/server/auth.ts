import { auth } from "@clerk/tanstack-react-start/server";
import type { ConvexHttpClient } from "convex/browser";
import { createConvexClient } from "./convex";

/** The authenticated caller plus a Convex client bound to their identity. */
export interface UserSession {
  /** Clerk user id of the person at the register. */
  userId: string;
  /** Clerk organization id of their business; the ownership key for every row in Convex. */
  orgId: string;
  convex: ConvexHttpClient;
}

/**
 * Resolves the current user and their business, and mints a Convex-audience
 * JWT for them.
 *
 * Mirrors what `ConvexProviderWithClerk` does in the browser: when the session
 * token already carries the `convex` audience it is used as-is, otherwise the
 * `convex` JWT template is requested.
 */
export async function requireSession(): Promise<UserSession> {
  const session = await auth();

  if (!session.userId) {
    throw new Error("Iniciá sesión para continuar.");
  }

  if (!session.orgId) {
    throw new Error("Elegí o creá tu negocio para continuar.");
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
    convex: createConvexClient(token),
  };
}
