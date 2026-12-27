import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  addToCart,
  cartStorageKey,
  parseStoredCart,
  removeFromCart,
  setCartQuantity,
  type StoreCartLine,
} from "#/lib/store-cart";

/*
 * The buyer's cart in localStorage, one per store, shared by every tab: a
 * change in one tab reaches the others through the storage event. Where
 * localStorage is unavailable (a locked-down browser) the cart lives in
 * memory for the visit.
 */

const listeners = new Set<() => void>();
const memory = new Map<string, string>();
/**
 * Keys whose last write localStorage refused (a full quota, a private mode
 * that reads but does not write): from then on they are read from memory,
 * or the cart would keep reading the stale stored copy.
 */
const memoryOnly = new Set<string>();

function readRaw(key: string): string | null {
  if (memoryOnly.has(key)) return memory.get(key) ?? null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

function writeRaw(key: string, raw: string | null) {
  try {
    if (raw === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, raw);
  } catch {
    memoryOnly.add(key);
    if (raw === null) memory.delete(key);
    else memory.set(key, raw);
  }
}

/** The parsed cart per key, kept while its stored text is the same. */
const snapshots = new Map<string, { raw: string | null; lines: StoreCartLine[] }>();

function readCart(key: string): StoreCartLine[] {
  const raw = readRaw(key);
  const cached = snapshots.get(key);
  if (cached && cached.raw === raw) return cached.lines;
  const lines = parseStoredCart(raw);
  snapshots.set(key, { raw, lines });
  return lines;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith("store-cart:")) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const EMPTY: StoreCartLine[] = [];

/** The store's cart and what changes it. Empty during server rendering. */
export function useStoreCart(slug: string) {
  const key = cartStorageKey(slug);
  const lines = useSyncExternalStore(
    subscribe,
    () => readCart(key),
    () => EMPTY,
  );
  const update = useCallback(
    (change: (lines: StoreCartLine[]) => StoreCartLine[]) => {
      const next = change(readCart(key));
      writeRaw(key, next.length === 0 ? null : JSON.stringify(next));
      for (const listener of listeners) listener();
    },
    [key],
  );
  const add = useCallback(
    (productId: string, quantity = 1) =>
      update((current) => addToCart(current, productId, quantity)),
    [update],
  );
  const clear = useCallback(() => update(() => []), [update]);
  return useMemo(
    () => ({
      lines,
      add,
      setQuantity: (productId: string, quantity: number) =>
        update((current) => setCartQuantity(current, productId, quantity)),
      remove: (productId: string) =>
        update((current) => removeFromCart(current, productId)),
      clear,
    }),
    [lines, add, clear, update],
  );
}
