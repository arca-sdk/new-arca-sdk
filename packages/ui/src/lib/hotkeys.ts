import { useEffect, useSyncExternalStore } from "react";

/**
 * A keyboard chord. `mod` is Ctrl on Windows/Linux and ⌘ on macOS, so one
 * definition serves both platforms.
 */
export interface Hotkey {
  key: string;
  mod?: boolean;
  shift?: boolean;
}

/** Chords shared by the receipt forms so every app answers the same keys. */
export const INVOICE_HOTKEYS = {
  /** Create the receipt and send it straight to the thermal printer. */
  createAndPrint: { key: "Enter", mod: true } satisfies Hotkey,
  /** Create the receipt without printing (where plain Enter is taken). */
  create: { key: "Enter", mod: true, shift: true } satisfies Hotkey,
};

export function matchesHotkey(event: KeyboardEvent, hotkey: Hotkey): boolean {
  return (
    event.key === hotkey.key &&
    (event.ctrlKey || event.metaKey) === (hotkey.mod ?? false) &&
    event.shiftKey === (hotkey.shift ?? false) &&
    !event.altKey
  );
}

/**
 * Runs `handler` when the chord is pressed anywhere on the page, so it works
 * while typing in an input as well as with focus on a button. Events another
 * component already handled (e.g. Enter inside an open Select) are ignored,
 * and the browser default is cancelled so Ctrl+Enter never doubles as an
 * implicit form submission.
 */
export function useHotkey(
  hotkey: Hotkey,
  handler: () => void,
  enabled = true,
): void {
  const { key, mod, shift } = hotkey;
  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.defaultPrevented) return;
      if (!matchesHotkey(event, { key, mod, shift })) return;
      event.preventDefault();
      handler();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled, handler, key, mod, shift]);
}

const subscribeNever = () => () => {};
const isMacClient = () => /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Human-readable label for a chord ("Ctrl+Enter" / "⌘+Enter"). Renders the
 * Ctrl form on the server and swaps to ⌘ after hydration on Apple devices.
 */
export function useHotkeyLabel(hotkey: Hotkey): string {
  const isMac = useSyncExternalStore(subscribeNever, isMacClient, () => false);
  const parts: string[] = [];
  if (hotkey.mod) parts.push(isMac ? "⌘" : "Ctrl");
  if (hotkey.shift) parts.push("Shift");
  parts.push(hotkey.key);
  return parts.join("+");
}
