import { useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@arca-sdk/ui/components/button";

const PAGE_SIZE = 50;
const TABLE_MEDIA = "(min-width: 48rem)"; // Tailwind md

function subscribeToWidth(notify: () => void) {
  const media = window.matchMedia(TABLE_MEDIA);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

function useTableLayout() {
  return useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(TABLE_MEDIA).matches,
    () => false,
  );
}

/**
 * Keep one set of actions and print buttons mounted. Apply this only after
 * the day's totals and filters have seen every receipt. Operators who want
 * browser Find across the whole day can reveal the rest in one step.
 */
export function useReceiptPage<T>(rows: readonly T[]) {
  const table = useTableLayout();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const visible = useMemo(() => rows.slice(0, limit), [rows, limit]);
  const more = limit < rows.length && (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <span className="text-sm text-muted-foreground" role="status">
        {visible.length} de {rows.length}
      </span>
      <Button variant="outline" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
        Ver más comprobantes
      </Button>
      {limit + PAGE_SIZE < rows.length && (
        <Button variant="ghost" onClick={() => setLimit(Infinity)}>
          Ver todos
        </Button>
      )}
    </div>
  );
  return { table, visible, more };
}
