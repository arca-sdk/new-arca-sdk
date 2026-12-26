import { useQuery } from "@tanstack/react-query";
import { useMatch } from "@tanstack/react-router";
import { seedSettings, settingsQuery, type SettingsContext } from "@arca-sdk/settings/query";
import type { RouteSession } from "@arca-sdk/ui/lib/route-session";
import { getSettings } from "#/server/settings";

export function settingsQueryOptions(session: RouteSession | undefined) {
  return settingsQuery(session?.orgRole === "org:admin" ? session : undefined, () => getSettings());
}

export function useSettings() {
  const session = useMatch({
    from: "/_authed",
    shouldThrow: false,
    select: (match) => match.context.session,
  });
  return useQuery(settingsQueryOptions(session));
}

export function loadSettings({ context }: { context: SettingsContext }) {
  if (import.meta.env.SSR && context.session.orgRole === "org:admin") {
    return seedSettings(context, () => getSettings());
  }
}
