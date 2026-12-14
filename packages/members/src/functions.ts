import { auth, clerkClient } from "@clerk/tanstack-react-start/server";
import { createServerFn } from "@tanstack/react-start";
import * as members from "./members.ts";

async function requireAdminOrgId() {
  const { userId, orgId, orgRole } = await auth();
  if (!userId || !orgId || orgRole !== "org:admin") {
    throw new Error("Solo un administrador puede gestionar el equipo.");
  }
  return orgId;
}

const emailInput = (input: { email: string }) =>
  typeof input?.email === "string" ? input.email : "";

export const addMemberByEmail = createServerFn({ method: "POST" })
  .validator(emailInput)
  .handler(async ({ data }) => {
    const organizationId = await requireAdminOrgId();
    return members.addMemberByEmail(clerkClient(), {
      organizationId,
      email: data,
    });
  });

export const listPendingMembers = createServerFn({ method: "GET" }).handler(
  async () => {
    const organizationId = await requireAdminOrgId();
    return members.listPendingMembers(clerkClient(), organizationId);
  },
);

export const removePendingMember = createServerFn({ method: "POST" })
  .validator(emailInput)
  .handler(async ({ data }) => {
    const organizationId = await requireAdminOrgId();
    await members.removePendingMember(clerkClient(), {
      organizationId,
      email: data,
    });
  });

export const checkMemberships = createServerFn({ method: "POST" }).handler(
  async () => {
    const { userId } = await auth();
    if (!userId) throw new Error("Iniciá sesión para continuar.");
    return members.checkMemberships(clerkClient(), userId);
  },
);
