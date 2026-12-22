// Clerk's session cookie follows the focused tab. A background refetch needs
// a token for the organization in this tab's pending-members query key.
export const expectedOrgHeader = "X-Team-Organization";

export async function teamHeaders(
  orgId: string,
  auth: {
    orgId?: string | null;
    getToken: (options: { organizationId: string }) => Promise<string | null>;
  },
) {
  if (auth.orgId !== orgId) {
    throw new Error("Cambió la organización. Recargá la página.");
  }
  const token = await auth.getToken({ organizationId: orgId });
  if (!token) throw new Error("Iniciá sesión para continuar.");
  return { Authorization: `Bearer ${token}`, [expectedOrgHeader]: orgId };
}
