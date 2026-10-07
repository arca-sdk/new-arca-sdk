import type { QueryCtx } from "./_generated/server";

/** The two staff roles. Clerk org role `admin` = cashier, rest = waiter. */
export type StaffRole = "cashier" | "waiter";

export interface OrgSession {
  /** Clerk user id of the caller. */
  userId: string;
  /** Clerk organization id; the ownership key for every row in Convex. */
  orgId: string;
  role: StaffRole;
}

/**
 * The caller's restaurant membership, taken from the verified JWT.
 *
 * Ownership is always derived here and never accepted as a function argument:
 * an `orgId` parameter would let any authenticated client read or write
 * another restaurant's tables, orders and credentials. With Clerk's Convex
 * integration the token is the session token itself, where the *active*
 * organization travels as `o: { id, rol }`; `rol` is the role key without
 * the `org:` prefix (`admin`, `member`).
 */
export async function requireOrg(ctx: QueryCtx): Promise<OrgSession> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("No autenticado.");
  }

  const o = identity["o"];
  const org =
    typeof o === "object" && o !== null ? (o as Record<string, unknown>) : {};
  const orgId = org["id"];
  if (typeof orgId !== "string" || orgId.length === 0) {
    throw new Error(
      "Sin restaurante activo. Elegí o creá tu restaurante para continuar.",
    );
  }

  const role: StaffRole = org["rol"] === "admin" ? "cashier" : "waiter";

  return { userId: identity.subject, orgId, role };
}

/** Like requireOrg, but only lets the cashier (org admin) through. */
export async function requireCashier(ctx: QueryCtx): Promise<OrgSession> {
  const session = await requireOrg(ctx);
  if (session.role !== "cashier") {
    throw new Error("Solo el cajero puede realizar esta acción.");
  }
  return session;
}
