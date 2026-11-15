import { useEffect, useSyncExternalStore } from "react";

/**
 * A keyboard chord. `mod` is Ctrl on Windows/Linux and ⌘ on macOS, so one
 * definition serves both platforms.
 */
export interface Hotkey {
  key: string;
  mod?: boolean;
  shift?: boolean;
  /** Alt on Windows/Linux, ⌥ on macOS. */
  alt?: boolean;
}

/** Chords shared by the receipt forms so every app answers the same keys. */
export const INVOICE_HOTKEYS = {
  /** Create the receipt and send it straight to the thermal printer. */
  createAndPrint: { key: "Enter", mod: true } satisfies Hotkey,
  /** Create the receipt without printing (where plain Enter is taken). */
  create: { key: "Enter", mod: true, shift: true } satisfies Hotkey,
  /**
   * Record a sale without an ARCA invoice and print its non-fiscal ticket
   * (the fallback when ARCA is unreachable).
   */
  saleAndPrint: { key: "Enter", mod: true, alt: true } satisfies Hotkey,
  /** Record a sale without an ARCA invoice and without printing anything. */
  sale: { key: "Enter", mod: true, alt: true, shift: true } satisfies Hotkey,
};

/** Chords for building the ticket itself, before any receipt is created. */
export const CART_HOTKEYS = {
  /**
   * Open the form for an item that is not in the catalog (name + price typed
   * by hand). A bare function key, as on classic registers: the scanner owns
   * Enter and the browser leaves F2 alone.
   */
  customItem: { key: "F2" } satisfies Hotkey,
  /**
   * Open the product search (by name or code). The next function key over,
   * as on registers where the code field only takes codes and a key opens
   * the lookup; the browser's own F3 (find in page) is cancelled.
   */
  search: { key: "F3" } satisfies Hotkey,
  /**
   * Open the cheat sheet of keys and entry syntax. The register screen faces
   * the customer too, so the instructions live behind this key instead of on
   * the screen; F1 is the browser's own help key and is taken over here.
   */
  help: { key: "F1" } satisfies Hotkey,
  /**
   * Open the list of the latest tickets emitted, to reprint one or read its
   * total to a customer who came back, without leaving the register for
   * the history page (which also shows the day's takings). The next
   * function key over from the search; the browser has no use for F4.
   */
  recentReceipts: { key: "F4" } satisfies Hotkey,
  /**
   * Open the return search: find the sale a customer brings something back
   * from by the code on its ticket, its factura's number or a product it
   * sold, however long ago. F5 reloads the page and browsers use F6 and F7
   * (address bar, caret browsing), so it takes the next free key.
   */
  returns: { key: "F8" } satisfies Hotkey,
};

/** The editor chords, for screens whose working state can be walked back. */
export const EDIT_HOTKEYS = {
  undo: { key: "z", mod: true } satisfies Hotkey,
  redo: { key: "z", mod: true, shift: true } satisfies Hotkey,
  /** The Windows-style redo, answered alongside `redo`. */
  redoAlt: { key: "y", mod: true } satisfies Hotkey,
};

export function matchesHotkey(event: KeyboardEvent, hotkey: Hotkey): boolean {
  return (
    // Shift turns "z" into "Z"; the chord names the key, not the character.
    event.key.toLowerCase() === hotkey.key.toLowerCase() &&
    (event.ctrlKey || event.metaKey) === (hotkey.mod ?? false) &&
    event.shiftKey === (hotkey.shift ?? false) &&
    event.altKey === (hotkey.alt ?? false)
  );
}

export interface HotkeyOptions {
  /**
   * Leave the chord to the browser while the user is editing text: focus in
   * a field that has something typed in it. This is for chords the browser
   * already gives a meaning inside text (Ctrl+Z, Ctrl+Y), so an undo aimed
   * at a typo in the CUIT field is not stolen by the page-level undo.
   */
  yieldToTextEditing?: boolean;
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
  { yieldToTextEditing = false }: HotkeyOptions = {},
): void {
  const { key, mod, shift, alt } = hotkey;
  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.defaultPrevented) return;
      if (!matchesHotkey(event, { key, mod, shift, alt })) return;
      if (yieldToTextEditing && isEditingText(event.target)) return;
      event.preventDefault();
      handler();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled, handler, key, mod, shift, alt, yieldToTextEditing]);
}

/**
 * Whether the key event lands in a field with text in it. Text the page left
 * in a field itself, marked `data-not-typed` (the code the register keeps
 * selected after an add), is not the user's editing: there is nothing of
 * theirs to undo in it, so the chord stays the page's.
 */
function isEditingText(target: EventTarget | null): boolean {
  if (target instanceof HTMLElement && target.dataset.notTyped !== undefined) {
    return false;
  }
  if (target instanceof HTMLTextAreaElement) return target.value !== "";
  if (target instanceof HTMLInputElement) return target.value !== "";
  return target instanceof HTMLElement && target.isContentEditable;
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
  if (hotkey.alt) parts.push(isMac ? "⌥" : "Alt");
  if (hotkey.shift) parts.push("Shift");
  // Letters read as "Ctrl+Z", not "Ctrl+z"; named keys stay as they are.
  parts.push(hotkey.key.length === 1 ? hotkey.key.toUpperCase() : hotkey.key);
  return parts.join("+");
}
