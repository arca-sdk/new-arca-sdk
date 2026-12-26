import { createServerFn } from "@tanstack/react-start";
import { auth } from "@clerk/tanstack-react-start/server";

/** Read the document's identity without loading the invoicing service. */
export const getAuthState = createServerFn({ method: "GET" }).handler(
  async () => {
    const { userId, sessionId, orgId, orgRole } = await auth();
    return { userId, sessionId, orgId: orgId ?? null, orgRole: orgRole ?? null };
  },
);
