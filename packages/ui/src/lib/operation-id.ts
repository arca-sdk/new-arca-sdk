import { useEffect, useMemo, useRef, type DependencyList } from "react";

/** The idempotency key of one request, as handed out by `useOperationId`. */
export interface OperationId {
  /**
   * The key for the attempt about to be sent: the same one as the previous
   * attempt when nothing changed (so the server replays its recorded
   * result), a fresh one otherwise.
   */
  acquire(): string;
  /** Forget the key once the operation succeeded, so the next one is new. */
  clear(): void;
}

/**
 * Idempotency key for a server call that must not run twice — a factura,
 * a sale. The key identifies one request *as it will be sent*: `inputs` must
 * list every value that ends up in the request (cart, amount, invoice class,
 * receiver…), and whenever one of them changes the key is dropped so the
 * next attempt starts a new operation. A plain retry (the response got lost)
 * keeps the key, and the server hands back what it already recorded instead
 * of doing the work again.
 */
export function useOperationId(inputs: DependencyList): OperationId {
  const id = useRef<string | undefined>(undefined);
  // `inputs` is the dependency list on purpose: any change means the request
  // would differ from the one this key was issued for.
  useEffect(() => {
    id.current = undefined;
  }, inputs);
  return useMemo(
    () => ({
      acquire: () => (id.current ??= crypto.randomUUID()),
      clear: () => {
        id.current = undefined;
      },
    }),
    [],
  );
}
