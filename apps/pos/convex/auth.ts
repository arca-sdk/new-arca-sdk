import type { QueryCtx } from "./_generated/server";

/**
 * The Clerk user id of the caller, taken from the verified JWT.
 *
 * Ownership is always derived here and never accepted as a function argument:
 * a `userId` parameter would let any authenticated client read or overwrite
 * another user's certificate, tickets and invoices.
 */
export async function requireUserId(ctx: QueryCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("No autenticado.");
  }
  return identity.subject;
}
