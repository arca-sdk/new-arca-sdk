import { ExpectedActionError } from "@arca-sdk/telemetry/convex";
import type { Auth } from "convex/server";

/** What queries, mutations and actions share: the verified caller. */
type AuthCtx = { auth: Auth };

/** The caller, as the verified JWT describes them. */
export interface OrgSession {
  /** Clerk organization id of the business; the ownership key of every row. */
  orgId: string;
  /** Clerk user id of the person at the register. */
  userId: string;
  /** Owners are Clerk's `admin`; whoever they invite is a `member`. */
  role: OrgRole;
}

export type OrgRole = "admin" | "member";

/**
 * The active organization of a token. Clerk's Convex integration sends the
 * session token itself, where the organization travels as `o: { id }`; a
 * `convex` JWT template (or a custom session claim) names it `org_id`
 * instead. Both are read so that moving between the two setups in the Clerk
 * dashboard does not lock every business out.
 */
function activeOrg(
  identity: Record<string, unknown>,
): { orgId: string; role: OrgRole } | null {
  const o = identity["o"];
  const nested = typeof o === "object" && o !== null ? (o as Record<string, unknown>) : {};
  const orgId = nested["id"] ?? identity["org_id"];
  if (typeof orgId !== "string" || orgId.length === 0) return null;
  // `o.rol` drops the `org:` prefix that `org_role` carries.
  const role = nested["rol"] ?? identity["org_role"];
  return { orgId, role: role === "admin" || role === "org:admin" ? "admin" : "member" };
}

/**
 * The caller's business, taken from the verified JWT.
 *
 * Ownership is always derived here and never accepted as a function argument:
 * an `orgId` parameter would let any authenticated client read or overwrite
 * another business's certificate, tickets and invoices.
 */
export async function requireOrg(ctx: AuthCtx): Promise<OrgSession> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ExpectedActionError("No autenticado.");
  }
  const org = activeOrg(identity);
  if (!org) {
    throw new ExpectedActionError("Sin negocio activo. Elegí o creá tu negocio para continuar.");
  }
  return { ...org, userId: identity.subject };
}

/** The Clerk organization id of the caller's business. */
export async function requireOrgId(ctx: AuthCtx): Promise<string> {
  return (await requireOrg(ctx)).orgId;
}

/**
 * Like requireOrgId, for what only the owner may change: the ARCA
 * credentials and the fiscal data every receipt of the business carries.
 */
export async function requireAdminOrgId(ctx: AuthCtx): Promise<string> {
  const session = await requireOrg(ctx);
  if (session.role !== "admin") {
    throw new ExpectedActionError("Solo un administrador del negocio puede cambiar esto.");
  }
  return session.orgId;
}
