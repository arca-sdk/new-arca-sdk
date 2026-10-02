import { Button } from "@arca-sdk/ui/components/button";

/**
 * A query that failed, with a way to try again. The page queries do not
 * throw to the route, so without this a failed one would sit on "Cargando…"
 * forever. `message` says what could not be loaded.
 */
export function QueryError({
  message,
  error,
  onRetry,
}: {
  message: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p className="text-destructive">
        {message}: {error instanceof Error ? error.message : String(error)}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}
