import type { ReactNode } from "react";
import { ClerkProvider, useAuth } from "@clerk/tanstack-react-start";
import type { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { withTokenRetry } from "@arca-sdk/ui/lib/outage-auth";

// Keep the same token hook across renders, including during a network outage.
const useConvexAuth = withTokenRetry(useAuth);

export default function StaffProvider({
  client,
  children,
}: {
  client: ConvexReactClient;
  children: ReactNode;
}) {
  return (
    <ClerkProvider>
      <ConvexProviderWithClerk client={client} useAuth={useConvexAuth}>
        {children}
      </ConvexProviderWithClerk>
    </ClerkProvider>
  );
}
