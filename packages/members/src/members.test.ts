import { describe, expect, it, vi } from "vitest";
import {
  addMemberByEmail,
  checkMemberships,
  listPendingMembers,
  removePendingMember,
  type MembersApi,
} from "./members.ts";

const email = "ana@gmail.com";
const organizationId = "org_1";
const userId = "user_ana";
const address = (emailAddress: string, status = "verified") => ({
  emailAddress,
  verification: { status },
});
const ana = {
  id: userId,
  firstName: "Ana",
  lastName: "Pérez",
  emailAddresses: [address("Ana@Gmail.com")],
};

function org(id: string, pendingMembers: Record<string, unknown> = {}) {
  return { id, privateMetadata: { pendingMembers } };
}

// Clerk deep-merges object patches and deletes keys whose value is null.
function mergeMetadata(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete target[key];
    else if (typeof value === "object") {
      const nested = (target[key] ??= {});
      mergeMetadata(
        nested as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else target[key] = value;
  }
}

function fakeClerk(organizations = [org(organizationId)]) {
  const byId = (id: string) => organizations.find((o) => o.id === id)!;
  const memberships = new Set<string>();
  const clerk = {
    users: {
      getUserList: vi
        .fn<MembersApi["users"]["getUserList"]>()
        .mockResolvedValue({
          data: [ana],
        }),
      getUser: vi.fn(async () => ana),
      getOrganizationMembershipList: vi.fn(async () => ({
        data: [...memberships]
          .slice(0, 1)
          .map((id) => ({ organization: { id } })),
        totalCount: memberships.size,
      })),
    },
    organizations: {
      getOrganization: vi.fn(
        async ({ organizationId }: { organizationId: string }) =>
          byId(organizationId),
      ),
      getOrganizationList: vi.fn(
        async ({ offset, limit }: { offset: number; limit: number }) => ({
          data: organizations.slice(offset, offset + limit),
          totalCount: organizations.length,
        }),
      ),
      getOrganizationMembershipList: vi.fn(
        async ({ organizationId }: { organizationId: string }) => ({
          data: memberships.has(organizationId) ? [{}] : [],
        }),
      ),
      createOrganizationMembership: vi.fn(
        async ({ organizationId }: { organizationId: string }) => {
          memberships.add(organizationId);
        },
      ),
      updateOrganizationMetadata: vi.fn<
        MembersApi["organizations"]["updateOrganizationMetadata"]
      >(async (id, { privateMetadata }) => {
        const organization = byId(id);
        mergeMetadata(organization.privateMetadata, privateMetadata);
        return structuredClone(organization);
      }),
    },
  } satisfies MembersApi;
  return { clerk, memberships };
}

describe("adding staff", () => {
  it("normalizes the email and grants only the member role", async () => {
    const { clerk } = fakeClerk();
    await expect(
      addMemberByEmail(clerk, { organizationId, email: " Ana@Gmail.com " }),
    ).resolves.toEqual({ status: "added", name: "Ana Pérez" });
    expect(clerk.users.getUserList).toHaveBeenCalledWith({
      emailAddress: [email],
      limit: 10,
    });
    expect(
      clerk.organizations.createOrganizationMembership,
    ).toHaveBeenCalledWith({
      organizationId,
      userId,
      role: "org:member",
    });
  });

  it("rejects an invalid address without asking Clerk", async () => {
    const { clerk } = fakeClerk();
    await expect(
      addMemberByEmail(clerk, { organizationId, email: "ana@" }),
    ).resolves.toEqual({ status: "invalid_email" });
    expect(clerk.users.getUserList).not.toHaveBeenCalled();
  });

  it("keeps unknown and unverified addresses pending once, ordered by addition", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, {
        "older@example.com": { addedAt: 1 },
        "gone@example.com": null,
      }),
    ]);
    clerk.users.getUserList
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValue({
        data: [{ ...ana, emailAddresses: [address(email, "unverified")] }],
      });
    for (const input of [email, email.toUpperCase()]) {
      await expect(
        addMemberByEmail(clerk, { organizationId, email: input }),
      ).resolves.toEqual({ status: "pending", email });
    }
    expect(
      clerk.organizations.updateOrganizationMetadata,
    ).toHaveBeenCalledTimes(1);
    expect(
      clerk.organizations.createOrganizationMembership,
    ).not.toHaveBeenCalled();
    expect(await listPendingMembers(clerk, organizationId)).toEqual([
      { email: "older@example.com", addedAt: 1 },
      { email, addedAt: expect.any(Number) },
    ]);
  });

  it("clears stale verified aliases even when already a member", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, {
        [email]: { addedAt: 1 },
        "ana@work.com": { addedAt: 2 },
        "other@example.com": { addedAt: 3 },
      }),
    ]);
    clerk.users.getUserList.mockResolvedValue({
      data: [
        { ...ana, emailAddresses: [address(email), address("ana@work.com")] },
      ],
    });
    clerk.organizations.createOrganizationMembership.mockRejectedValue({
      errors: [{ code: "already_a_member_in_organization" }],
    });
    await expect(
      addMemberByEmail(clerk, { organizationId, email }),
    ).resolves.toEqual({ status: "already_member", name: "Ana Pérez" });
    expect(await listPendingMembers(clerk, organizationId)).toEqual([
      { email: "other@example.com", addedAt: 3 },
    ]);
  });
});

describe("checking memberships at sign-in", () => {
  it("joins only the teams that still list a verified address", async () => {
    const { clerk, memberships } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
      org("revoked", { [email]: { addedAt: 2 } }),
      org("other", { "other@example.com": { addedAt: 3 } }),
    ]);
    await removePendingMember(clerk, {
      organizationId: "revoked",
      email: " Ana@Gmail.com ",
    });
    await expect(checkMemberships(clerk, userId)).resolves.toEqual({
      count: 1,
      organizationId,
    });
    expect([...memberships]).toEqual([organizationId]);
    expect(await listPendingMembers(clerk, organizationId)).toEqual([]);
    // A removed member cannot rejoin just by signing in.
    memberships.clear();
    await expect(checkMemberships(clerk, userId)).resolves.toEqual({
      count: 0,
      organizationId: null,
    });
  });

  it("does not trust an unverified address at sign-in", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
    ]);
    clerk.users.getUser.mockResolvedValue({
      ...ana,
      emailAddresses: [
        address(email, "unverified"),
        address("other@example.com"),
      ],
    });
    await checkMemberships(clerk, userId);
    expect(
      clerk.organizations.createOrganizationMembership,
    ).not.toHaveBeenCalled();
  });

  it("checks every page and never opens one business on behalf of a user in several", async () => {
    const { clerk, memberships } = fakeClerk([
      org("first", { [email]: { addedAt: 1 } }),
      ...Array.from({ length: 99 }, (_, index) => org(String(index))),
      org("last", { [email]: { addedAt: 2 } }),
    ]);
    memberships.add("existing");
    await expect(checkMemberships(clerk, userId)).resolves.toEqual({
      count: 3,
      organizationId: null,
    });
    expect([...memberships]).toEqual(["existing", "first", "last"]);
    expect(clerk.organizations.getOrganization).toHaveBeenCalledTimes(2);
  });

  it("rechecks a match withdrawn after the page was fetched", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
    ]);
    clerk.organizations.getOrganization.mockResolvedValueOnce(
      org(organizationId),
    );
    await checkMemberships(clerk, userId);
    expect(
      clerk.organizations.createOrganizationMembership,
    ).not.toHaveBeenCalled();
  });

  it("finds a direct addition on retry", async () => {
    const { clerk, memberships } = fakeClerk();
    expect((await checkMemberships(clerk, userId)).count).toBe(0);
    memberships.add(organizationId);
    expect((await checkMemberships(clerk, userId)).organizationId).toBe(
      organizationId,
    );
  });

  it("retains a full team's pending entry and still joins another team", async () => {
    const { clerk } = fakeClerk([
      org("full", { [email]: { addedAt: 1 } }),
      org(organizationId, { [email]: { addedAt: 2 } }),
    ]);
    clerk.organizations.createOrganizationMembership.mockRejectedValueOnce({
      errors: [{ code: "organization_membership_quota_exceeded" }],
    });
    expect((await checkMemberships(clerk, userId)).organizationId).toBe(
      organizationId,
    );
    expect(await listPendingMembers(clerk, "full")).toEqual([
      { email, addedAt: 1 },
    ]);
  });

  it("allows a retry when Clerk confirms a failed join created no membership", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
    ]);
    clerk.organizations.createOrganizationMembership.mockRejectedValueOnce(
      new Error("timeout"),
    );
    await expect(checkMemberships(clerk, userId)).rejects.toThrow("timeout");
    expect(
      clerk.organizations.getOrganizationMembershipList,
    ).toHaveBeenCalledWith({
      organizationId,
      userId: [userId],
      limit: 1,
    });
    expect(await listPendingMembers(clerk, organizationId)).toEqual([
      { email, addedAt: 1 },
    ]);
    expect((await checkMemberships(clerk, userId)).organizationId).toBe(
      organizationId,
    );
  });

  it("consumes the entry if Clerk created the membership but its response was lost", async () => {
    const { clerk, memberships } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
    ]);
    clerk.organizations.createOrganizationMembership.mockImplementationOnce(
      async () => {
        memberships.add(organizationId);
        throw new Error("timeout");
      },
    );
    expect((await checkMemberships(clerk, userId)).organizationId).toBe(
      organizationId,
    );
    memberships.clear();
    expect((await checkMemberships(clerk, userId)).count).toBe(0);
    expect(
      clerk.organizations.createOrganizationMembership,
    ).toHaveBeenCalledTimes(1);
  });

  it.each(["quota", "timeout"])(
    "does not undo an admin removal during %s recovery",
    async (failure) => {
      const { clerk } = fakeClerk([
        org(organizationId, { [email]: { addedAt: 1 } }),
      ]);
      clerk.organizations.createOrganizationMembership.mockImplementationOnce(
        async () => {
          await removePendingMember(clerk, { organizationId, email });
          if (failure === "quota") {
            throw Object.assign(new Error(failure), {
              errors: [{ code: "organization_membership_quota_exceeded" }],
            });
          }
          throw new Error(failure);
        },
      );
      if (failure === "quota") await checkMemberships(clerk, userId);
      else
        await expect(checkMemberships(clerk, userId)).rejects.toThrow(
          "timeout",
        );
      expect(await listPendingMembers(clerk, organizationId)).toEqual([]);
      expect((await checkMemberships(clerk, userId)).count).toBe(0);
      expect(
        clerk.organizations.createOrganizationMembership,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the entry blocked when the outcome cannot be verified", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
    ]);
    clerk.organizations.createOrganizationMembership.mockRejectedValueOnce(
      new Error("timeout"),
    );
    clerk.organizations.getOrganizationMembershipList.mockRejectedValueOnce(
      new Error("offline"),
    );
    await expect(checkMemberships(clerk, userId)).rejects.toThrow("offline");
    expect((await checkMemberships(clerk, userId)).count).toBe(0);
    expect(
      clerk.organizations.createOrganizationMembership,
    ).toHaveBeenCalledTimes(1);
  });

  it("checks that the entry still exists when reserving it", async () => {
    const { clerk } = fakeClerk();
    clerk.organizations.getOrganization.mockResolvedValueOnce(
      org(organizationId, { [email]: { addedAt: 1 } }),
    );
    await expect(
      addMemberByEmail(clerk, { organizationId, email }),
    ).resolves.toEqual({ status: "withdrawn" });
    expect(
      clerk.organizations.createOrganizationMembership,
    ).not.toHaveBeenCalled();
  });

  it("never grants access if reserving the pending entry failed", async () => {
    const { clerk } = fakeClerk([
      org(organizationId, { [email]: { addedAt: 1 } }),
    ]);
    clerk.organizations.updateOrganizationMetadata.mockRejectedValue(
      new Error("offline"),
    );
    await expect(checkMemberships(clerk, userId)).rejects.toThrow("offline");
    expect(
      clerk.organizations.createOrganizationMembership,
    ).not.toHaveBeenCalled();
  });
});
