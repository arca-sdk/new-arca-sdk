import { beforeEach, expect, it, vi } from "vitest";
import {
  addMemberByEmail,
  checkMemberships,
  listPendingMembers,
  removePendingMember,
} from "./functions.ts";

const { auth, clerkClient } = vi.hoisted(() => ({
  auth: vi.fn(),
  clerkClient: vi.fn(),
}));
vi.mock("@clerk/tanstack-react-start/server", () => ({ auth, clerkClient }));

// Exercise server handlers and their input validators without starting either app.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (data: unknown) => data;
    return {
      validator(fn: typeof validate) {
        validate = fn;
        return this;
      },
      handler(fn: (input: { data: unknown }) => unknown) {
        return (input?: { data?: unknown }) =>
          fn({ data: validate(input?.data) });
      },
    };
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
});

const input = { data: { email: "ana@example.com", organizationId: "other" } };

it.each([
  {},
  { userId: "user" },
  { userId: "user", orgId: "active", orgRole: "org:member" },
])(
  "denies team management without an active admin session %j",
  async (session) => {
    auth.mockResolvedValue(session);
    await expect(addMemberByEmail(input)).rejects.toThrow("administrador");
    await expect(listPendingMembers()).rejects.toThrow("administrador");
    await expect(removePendingMember(input)).rejects.toThrow("administrador");
    expect(clerkClient).not.toHaveBeenCalled();
  },
);

it("takes the organization from the admin session even with a forged input", async () => {
  auth.mockResolvedValue({
    userId: "user",
    orgId: "active",
    orgRole: "org:admin",
  });
  const updateOrganizationMetadata = vi.fn();
  clerkClient.mockReturnValue({
    organizations: { updateOrganizationMetadata },
  });
  await removePendingMember(input);
  expect(updateOrganizationMetadata).toHaveBeenCalledWith("active", {
    privateMetadata: { pendingMembers: { "ana@example.com": null } },
  });
});

it("requires a signed-in user to claim a membership", async () => {
  auth.mockResolvedValue({});
  await expect(checkMemberships()).rejects.toThrow("Iniciá sesión");
  expect(clerkClient).not.toHaveBeenCalled();
});
