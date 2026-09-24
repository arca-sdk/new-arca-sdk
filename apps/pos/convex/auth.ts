import type { QueryCtx } from "./_generated/server";

/** The caller, as the verified JWT describes them. */
export interface OrgSession {
  /** Clerk organization id of the business; the ownership key of every row. */
  orgId: string;
  /** Clerk user id of the person at the register. */
  userId: string;
}

/**
 * The active organization of a token. Clerk's Convex integration sends the
 * session token itself, where the organization travels as `o: { id }`; a
 * `convex` JWT template (or a custom session claim) names it `org_id`
 * instead. Both are read so that moving between the two setups in the Clerk
 * dashboard does not lock every business out.
 */
function activeOrgId(identity: Record<string, unknown>): string | null {
  const o = identity["o"];
  const nested =
    typeof o === "object" && o !== null ? (o as Record<string, unknown>)["id"] : undefined;
  const orgId = nested ?? identity["org_id"];
  return typeof orgId === "string" && orgId.length > 0 ? orgId : null;
}

/**
 * The caller's business, taken from the verified JWT.
 *
 * Ownership is always derived here and never accepted as a function argument:
 * an `orgId` parameter would let any authenticated client read or overwrite
 * another business's certificate, tickets and invoices.
 */
export async function requireOrg(ctx: QueryCtx): Promise<OrgSession> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("No autenticado.");
  }
  const orgId = activeOrgId(identity);
  if (!orgId) {
    throw new Error("Sin negocio activo. Elegí o creá tu negocio para continuar.");
  }
  return { orgId, userId: identity.subject };
}

/** The Clerk organization id of the caller's business. */
export async function requireOrgId(ctx: QueryCtx): Promise<string> {
  return (await requireOrg(ctx)).orgId;
}
