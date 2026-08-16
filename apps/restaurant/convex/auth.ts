import type { QueryCtx } from "./_generated/server";

/** The two staff roles. Clerk org role `org:admin` = cashier, rest = waiter. */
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
 * another restaurant's tables, orders and credentials. The `org_id` /
 * `org_role` claims must be added to Clerk's `convex` JWT template (see
 * .env.example); they carry the caller's *active* organization.
 */
export async function requireOrg(ctx: QueryCtx): Promise<OrgSession> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("No autenticado.");
  }

  const orgId = identity["org_id"];
  if (typeof orgId !== "string" || orgId.length === 0) {
    throw new Error(
      "Sin organización activa. Elegí o creá un restaurante, y verificá que la plantilla JWT `convex` en Clerk incluya los claims org_id y org_role.",
    );
  }

  const role: StaffRole =
    identity["org_role"] === "org:admin" ? "cashier" : "waiter";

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
