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
  error?: unknown;
  describe?: (error: unknown) => string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p role="alert" className="text-destructive">
        {message}{error === undefined ? null : `: ${describe(error)}`}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}

/** Render only while required data is missing. Keep raw service errors private. */
export function QueryPending({
  queries,
  message,
  loading = "Cargando…",
}: {
  queries: readonly { isError: boolean; refetch: () => unknown }[];
  message: string;
  loading?: string;
}) {
  const failed = queries.find((query) => query.isError);
  if (!failed) return <p className="text-sm text-muted-foreground">{loading}</p>;
  return <QueryError message={message} onRetry={() => void failed.refetch()} />;
}
