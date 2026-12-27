import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { documentData } from "@arca-sdk/ui/lib/document-data";
import type { RouteSession } from "@arca-sdk/ui/lib/route-session";

/** The public view only. Saves invalidate the whole ["settings"] prefix. */
export function settingsQuery<T>(
  session: RouteSession | undefined,
  read: () => Promise<T>,
) {
  return queryOptions({
    queryKey: [
      "settings",
      session?.userId,
      session?.sessionId,
      session?.orgId,
      session?.orgRole,
    ],
    queryFn: read,
    enabled: !!session?.userId,
    // Navigating between pages shares a recent read. Returning from
    // another tab or reconnecting always rechecks the billing environment.
    staleTime: 30_000,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

export interface SettingsContext {
  queryClient: QueryClient;
  session: RouteSession;
}

/** Seed just this request's cache after the route and server guards run. */
export async function seedSettings<T>(
  { queryClient, session }: SettingsContext,
  read: () => Promise<T>,
) {
  const settings = await documentData(read);
  if (settings !== undefined) {
    queryClient.setQueryData(settingsQuery(session, read).queryKey, settings);
  }
}
