import { WifiOff } from "lucide-react";
import { cn } from "@arca-sdk/ui/lib/utils";
import { useServerConnection } from "#/lib/connection.ts";

/**
 * Shown on every page while the server is unreachable, so an outage is
 * never mistaken for a frozen app. The register keeps ringing up items from
 * its copy of the catalog; everything that writes (billing, catalog edits)
 * waits for the link, and each billing call is safe to repeat.
 */
export function ConnectionBanner({ className }: { className?: string }) {
  const { offline } = useServerConnection();
  if (!offline) return null;
  return (
    <div
      role="alert"
      className={cn(
        "flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300",
        className,
      )}
    >
      <WifiOff className="size-5 shrink-0" aria-hidden />
      <div>
        <p className="font-medium">Sin conexión con el servidor.</p>
        <p>
          En la caja se puede seguir escaneando con el catálogo ya cargado.
          Facturar, registrar ventas y editar el catálogo esperan a que vuelva
          la conexión.
        </p>
      </div>
    </div>
  );
}
