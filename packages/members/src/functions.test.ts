import { beforeEach, expect, it, vi } from "vitest";
import {
  addMemberByEmail,
  checkMemberships,
  listPendingMembers,
  removePendingMember,
} from "./functions.ts";
import { teamHeaders } from "./team-auth.ts";

const { auth, clerkClient, getRequestHeaders } = vi.hoisted(() => ({
  getRequestHeaders: vi.fn(),
  auth: vi.fn(),
  clerkClient: vi.fn(),
}));
vi.mock("@clerk/tanstack-react-start/server", () => ({ auth, clerkClient }));

vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders }));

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
  const getToken = vi.fn().mockResolvedValue("tab-token");
  const headers = await teamHeaders("active", { orgId: "active", getToken });
  expect(getToken).toHaveBeenCalledWith({ organizationId: "active" });
  expect(headers.Authorization).toBe("Bearer tab-token");
  getRequestHeaders.mockReturnValue(new Headers(headers));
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

it.each([
  ["cookie only", new Headers({ "X-Team-Organization": "active" })],
  ["missing organization", new Headers({ Authorization: "Bearer tab-token" })],
  [
    "different organization",
    new Headers({ Authorization: "Bearer tab-token", "X-Team-Organization": "other" }),
  ],
] as const)("rejects team requests with %s", async (_, headers) => {
  auth.mockResolvedValue({
    userId: "user",
    orgId: "active",
    orgRole: "org:admin",
  });
  getRequestHeaders.mockReturnValue(headers);
  await expect(listPendingMembers()).rejects.toThrow("organización");
  await expect(addMemberByEmail(input)).rejects.toThrow("organización");
  await expect(removePendingMember(input)).rejects.toThrow("organización");
  expect(clerkClient).not.toHaveBeenCalled();
});

it("stops before sending a stale team request or falling back to cookies", async () => {
  const getToken = vi.fn().mockResolvedValue(null);
  const tab = { orgId: "active", getToken };
  await expect(teamHeaders("other", tab)).rejects.toThrow("organización");
  expect(getToken).not.toHaveBeenCalled();
  await expect(teamHeaders("active", tab)).rejects.toThrow("sesión");
});
