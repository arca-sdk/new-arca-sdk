interface ClerkUser {
  id: string;
  firstName: string | null;
  lastName: string | null;
  emailAddresses: Array<{
    emailAddress: string;
    verification: { status: string } | null;
  }>;
}

interface Organization {
  id: string;
  privateMetadata: Record<string, unknown>;
}

/** The part of Clerk's backend API used by both apps. */
export interface MembersApi {
  users: {
    getUserList(params: {
      emailAddress: string[];
      limit: number;
    }): Promise<{ data: ClerkUser[] }>;
    getUser(userId: string): Promise<ClerkUser>;
    getOrganizationMembershipList(params: {
      userId: string;
      limit: number;
    }): Promise<{
      data: { organization: { id: string } }[];
      totalCount: number;
    }>;
  };
  organizations: {
    getOrganization(params: { organizationId: string }): Promise<Organization>;
    getOrganizationList(params: {
      offset: number;
      limit: number;
      orderBy: "+created_at";
    }): Promise<{ data: Organization[]; totalCount: number }>;
    updateOrganizationMetadata(
      organizationId: string,
      params: { privateMetadata: Record<string, unknown> },
    ): Promise<Organization>;
    getOrganizationMembershipList(params: {
      organizationId: string;
      userId: string[];
      limit: number;
    }): Promise<{ data: unknown[] }>;
    createOrganizationMembership(params: {
      organizationId: string;
      userId: string;
      role: "org:member";
    }): Promise<unknown>;
  };
}

export type AddMemberResult =
  | { status: "added" | "already_member"; name: string }
  | { status: "pending"; email: string }
  | { status: "limit_reached" | "invalid_email" | "withdrawn" };

interface PendingMember {
  email: string;
  addedAt: number;
}

export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : null;
}

function verifiedEmails(user: ClerkUser) {
  return user.emailAddresses
    .filter((address) => address.verification?.status === "verified")
    .map((address) => address.emailAddress.toLowerCase());
}

/** Only the backend can read the addresses waiting for their first sign-in. */
function pendingMembers(org: Organization, ownClaim?: string): PendingMember[] {
  const stored = org.privateMetadata?.pendingMembers;
  if (typeof stored !== "object" || stored === null) return [];
  return Object.entries(stored).flatMap(([email, entry]) => {
    if (typeof entry !== "object" || entry === null) return [];
    const claims = "claims" in entry ? entry.claims : null;
    const active =
      claims && typeof claims === "object"
        ? Object.entries(claims).filter(([, value]) => value)
        : [];
    if (
      ownClaim
        ? active.length !== 1 || active[0][0] !== ownClaim
        : active.length > 0
    ) {
      return [];
    }
    const addedAt = "addedAt" in entry ? entry.addedAt : undefined;
    return typeof addedAt === "number" ? [{ email, addedAt }] : [];
  });
}

// Clerk deep-merges these patches. Null removes just the selected address.
function writePending(
  clerk: MembersApi,
  organizationId: string,
  changes: Record<
    string,
    { addedAt: number } | { claims: Record<string, true | null> } | null
  >,
) {
  return clerk.organizations.updateOrganizationMetadata(organizationId, {
    privateMetadata: { pendingMembers: changes },
  });
}

export async function listPendingMembers(
  clerk: MembersApi,
  organizationId: string,
) {
  const org = await clerk.organizations.getOrganization({ organizationId });
  return pendingMembers(org).sort((a, b) => a.addedAt - b.addedAt);
}

export async function removePendingMember(
  clerk: MembersApi,
  { organizationId, email: input }: { organizationId: string; email: string },
) {
  const email = normalizeEmail(input);
  if (email) await writePending(clerk, organizationId, { [email]: null });
}

export async function addMemberByEmail(
  clerk: MembersApi,
  { organizationId, email: input }: { organizationId: string; email: string },
): Promise<AddMemberResult> {
  const email = normalizeEmail(input);
  if (!email) return { status: "invalid_email" };

  const { data: users } = await clerk.users.getUserList({
    emailAddress: [email],
    limit: 10,
  });
  // The search can also find an unverified address on another account.
  const user = users.find((u) => verifiedEmails(u).includes(email));
  const pending = await listPendingMembers(clerk, organizationId);
  if (!user) {
    if (!pending.some((p) => p.email === email)) {
      await writePending(clerk, organizationId, {
        [email]: { addedAt: Date.now() },
      });
    }
    return { status: "pending", email };
  }

  const verified = verifiedEmails(user);
  const status = await join(
    clerk,
    organizationId,
    user.id,
    pending.filter((p) => verified.includes(p.email)),
  );
  if (status === "limit_reached" || status === "withdrawn") return { status };
  const name =
    [user.firstName, user.lastName].filter(Boolean).join(" ") || email;
  return { status, name };
}

/**
 * The apps have multiple organizations and the user has no active one yet.
 * Check private metadata in pages, only on the organization picker. Never
 * send other organizations or their pending addresses to the client.
 */
async function claimPendingMemberships(clerk: MembersApi, userId: string) {
  const verified = verifiedEmails(await clerk.users.getUser(userId));
  if (!verified.length) return;

  let offset = 0;
  for (;;) {
    const { data, totalCount } = await clerk.organizations.getOrganizationList({
      offset,
      limit: 100,
      orderBy: "+created_at",
    });
    for (const org of data) {
      if (!pendingMembers(org).some((p) => verified.includes(p.email)))
        continue;
      // An admin may have withdrawn the entry since we fetched the page.
      const pending = await listPendingMembers(clerk, org.id);
      const matches = pending.filter((p) => verified.includes(p.email));
      if (matches.length) await join(clerk, org.id, userId, matches);
    }
    offset += data.length;
    if (!data.length || offset >= totalCount) return;
  }
}

export async function checkMemberships(clerk: MembersApi, userId: string) {
  await claimPendingMemberships(clerk, userId);

  // A cached browser list may predate a direct addition or a second team.
  // Never guess which business to open when there is more than one.
  const { data, totalCount } = await clerk.users.getOrganizationMembershipList({
    userId,
    limit: 1,
  });
  return {
    count: totalCount,
    organizationId: totalCount === 1 ? data[0].organization.id : null,
  };
}

/**
 * Only an admin adding an address writes addedAt. Reserve the entries with
 * a separate marker per attempt so retries can release just their own marker.
 * An admin deleting the entry also deletes addedAt, so a late release can
 * never make the address eligible again.
 */
async function join(
  clerk: MembersApi,
  organizationId: string,
  userId: string,
  pending: PendingMember[],
): Promise<"added" | "already_member" | "limit_reached" | "withdrawn"> {
  const claim = crypto.randomUUID();
  const mark = (active: true | null) =>
    writePending(
      clerk,
      organizationId,
      Object.fromEntries(
        pending.map(({ email }) => [email, { claims: { [claim]: active } }]),
      ),
    );

  if (pending.length) {
    const reserved = await mark(true);
    // The merged result also reflects any removal or other claim that won
    // the race between our read and the reservation.
    const available = pendingMembers(reserved, claim);
    if (!available.length) {
      await mark(null);
      return "withdrawn";
    }
  }

  let status: "added" | "already_member" = "added";
  try {
    await clerk.organizations.createOrganizationMembership({
      organizationId,
      userId,
      role: "org:member",
    });
  } catch (error) {
    const code = (error as { errors?: { code: string }[] } | null)?.errors?.[0]
      ?.code;
    if (code === "organization_membership_quota_exceeded") {
      if (pending.length) await mark(null);
      return "limit_reached";
    }
    if (code !== "already_a_member_in_organization") {
      if (!pending.length) throw error;
      // A lost response can follow a successful join. Only unblock retries
      // if Clerk confirms absence. If the lookup fails, stay fail-closed.
      const { data } = await clerk.organizations.getOrganizationMembershipList({
        organizationId,
        userId: [userId],
        limit: 1,
      });
      if (!data.length) {
        await mark(null);
        throw error;
      }
    }
    status = "already_member";
  }

  // If cleanup fails the marker still prevents automatic re-entry.
  if (pending.length) {
    await writePending(
      clerk,
      organizationId,
      Object.fromEntries(pending.map((p) => [p.email, null])),
    );
  }
  return status;
}
