import { Button } from "@arca-sdk/ui/components/button";

/**
 * A query that failed, with a way to try again. The page queries do not
 * throw to the route, so without this a failed one would sit on "Cargando…"
 * forever. `message` says what could not be loaded; `describe` turns the
 * error into words (an app may know a lost connection when it sees one).
 */
export function QueryError({
  message,
  error,
  describe = (cause) => (cause instanceof Error ? cause.message : String(cause)),
  onRetry,
}: {
  message: string;
  error: unknown;
  describe?: (error: unknown) => string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p className="text-destructive">
        {message}: {describe(error)}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}
