import { RefreshCw } from "lucide-react";
import { Button } from "./button.tsx";
import { useAppUpdate } from "../lib/app-update.ts";
import { cn } from "../lib/utils.ts";

/**
 * Shown on every page once a newer build is deployed, so nobody keeps
 * working on a page whose server has moved on (a stale page calls Convex
 * functions that may no longer exist or expect the same arguments). The
 * reload is the operator's call: it happens on the button, never on its
 * own, because it drops whatever is half done on screen.
 */
export function UpdateBanner({ className }: { className?: string }) {
  const { updateAvailable, reload } = useAppUpdate();
  if (!updateAvailable) return null;
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-sm text-sky-800 dark:text-sky-200",
        className,
      )}
    >
      <RefreshCw className="size-5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">Hay una versión nueva.</p>
        <p>
          Actualizá cuando termines lo que estás haciendo: la página se
          recarga y lo que no se guardó se pierde.
        </p>
      </div>
      <Button size="sm" onClick={reload}>
        <RefreshCw data-icon="inline-start" />
        Actualizar
      </Button>
    </div>
  );
}
