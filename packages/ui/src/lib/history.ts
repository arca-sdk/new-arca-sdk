import { useCallback, useMemo, useState } from "react";

/**
 * Undo/redo history over an immutable value: `present` is what the screen
 * shows, `past` holds the states undo walks back to (most recent last) and
 * `future` the ones redo walks forward to (next up last).
 */
export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
}

/** How many undo steps are kept; older ones fall off the far end. */
export const HISTORY_LIMIT = 100;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

/**
 * Records a new present. Anything that could be redone is dropped, as in
 * every editor: after an undo, a fresh edit starts a new branch. Setting the
 * same value again (by reference) is not a step.
 */
export function pushHistory<T>(history: History<T>, next: T): History<T> {
  if (Object.is(next, history.present)) return history;
  const past = [...history.past, history.present];
  return {
    past: past.length > HISTORY_LIMIT ? past.slice(-HISTORY_LIMIT) : past,
    present: next,
    future: [],
  };
}

/**
 * Rewrites every state — present, past and future — through `fn` without
 * adding a step: a correction to data the states carry (a catalog price or
 * promotion that changed underneath a cart), not an edit the user made and
 * could undo. States `fn` returns unchanged (by reference) are kept as is.
 */
export function amendHistory<T>(
  history: History<T>,
  fn: (state: T) => T,
): History<T> {
  const present = fn(history.present);
  const past = history.past.map(fn);
  const future = history.future.map(fn);
  const same = (a: readonly T[], b: readonly T[]) =>
    a.every((state, index) => Object.is(state, b[index]));
  if (
    Object.is(present, history.present) &&
    same(past, history.past) &&
    same(future, history.future)
  ) {
    return history;
  }
  return { past, present, future };
}

export function undoHistory<T>(history: History<T>): History<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1]!,
    future: [...history.future, history.present],
  };
}

export function redoHistory<T>(history: History<T>): History<T> {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[history.future.length - 1]!,
    future: history.future.slice(0, -1),
  };
}

export interface HistoryState<T> {
  value: T;
  /** Like a `useState` setter (value or updater); each call is one undo step. */
  set(update: T | ((current: T) => T)): void;
  undo(): void;
  redo(): void;
  /** Starts over from `value` with nothing to undo or redo. */
  reset(value: T): void;
  /** Rewrites every state through `fn` without adding a step (see amendHistory). */
  amend(fn: (state: T) => T): void;
  canUndo: boolean;
  canRedo: boolean;
}

/**
 * `useState` with undo and redo. Every `set` is one step back for `undo`;
 * `reset` wipes both stacks, for the moments a value must not be walked
 * back past (a cart that was just billed, say).
 */
export function useHistoryState<T>(initial: T | (() => T)): HistoryState<T> {
  const [history, setHistory] = useState<History<T>>(() =>
    createHistory(initial instanceof Function ? initial() : initial),
  );
  const set = useCallback((update: T | ((current: T) => T)) => {
    setHistory((current) =>
      pushHistory(
        current,
        update instanceof Function ? update(current.present) : update,
      ),
    );
  }, []);
  const undo = useCallback(() => setHistory(undoHistory), []);
  const redo = useCallback(() => setHistory(redoHistory), []);
  const reset = useCallback((value: T) => setHistory(createHistory(value)), []);
  const amend = useCallback(
    (fn: (state: T) => T) => setHistory((current) => amendHistory(current, fn)),
    [],
  );
  return useMemo(
    () => ({
      value: history.present,
      set,
      undo,
      redo,
      reset,
      amend,
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
    }),
    [history, set, undo, redo, reset, amend],
  );
}
