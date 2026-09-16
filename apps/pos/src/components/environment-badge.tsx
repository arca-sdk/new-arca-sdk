import { useQuery } from "@tanstack/react-query";
import { Badge } from "@arca-sdk/ui/components/badge";
import { settingsQueryOptions } from "#/lib/queries";

/**
 * Which ARCA environment the shop is billing against. Shown on every screen
 * (the register included) so a cashier never emits homologación invoices by
 * mistake; nothing while the settings load or ARCA is not configured yet.
 */
export function EnvironmentBadge() {
  const { data: settings } = useQuery(settingsQueryOptions);
  if (!settings?.configured) return null;
  return settings.environment === "production" ? (
    <Badge className="bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
      Producción
    </Badge>
  ) : (
    <Badge className="bg-amber-500/15 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400">
      Homologación
    </Badge>
  );
}
