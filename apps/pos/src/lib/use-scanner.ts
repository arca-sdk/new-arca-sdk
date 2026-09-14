import { useEffect, useRef } from "react";
import { createScanDetector } from "./scan-detector.ts";

/**
 * Hands every barcode scan on the page to `onScan`, wherever the focus is.
 *
 * A scanner in keyboard mode is just fast typing, so its characters land in
 * whatever field has the focus (the scan field, the product search, the
 * discount) before anything can tell them apart. The detector recognises
 * the burst by its timing on the trailing Enter; that Enter is then
 * swallowed so it submits nothing, the scanned text is taken back out of
 * the field, and the code goes to `onScan`. Typing at a person's pace is
 * never touched, and neither is a scan field's own Enter handling for a
 * code typed by hand.
 */
export function useScanner(onScan: (code: string) => void, enabled = true) {
  const handler = useRef(onScan);
  useEffect(() => {
    handler.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    const detector = createScanDetector();
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing) return;
      // Chords are hotkeys and a held key is a person; neither is a scan.
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) {
        detector.reset();
        return;
      }
      const code = detector.feed(event.key, event.timeStamp);
      if (code === undefined) return;
      // Capture phase, so React and the hotkeys never see this Enter.
      event.preventDefault();
      event.stopPropagation();
      stripTyped(event.target, code);
      handler.current(code);
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}

/**
 * Removes the scanned characters from the field they were typed into. They
 * sit right before the caret (the scanner typed them there), not
 * necessarily at the end: the caret may have been in the middle of a query.
 */
function stripTyped(target: EventTarget | null, code: string) {
  if (
    !(target instanceof HTMLInputElement) &&
    !(target instanceof HTMLTextAreaElement)
  ) {
    return;
  }
  // Null for input types without a caret (number, email…): those can only
  // have taken the code at the end.
  const caret = target.selectionEnd;
  const end = caret ?? target.value.length;
  const start = end - code.length;
  if (start < 0 || target.value.slice(start, end) !== code) return;
  const next = target.value.slice(0, start) + target.value.slice(end);
  // React compares against the value it last set, so a plain assignment
  // would be read as "unchanged": set it through the prototype's setter and
  // raise the event React listens to, so the controlled state follows.
  const prototype =
    target instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(target, next);
  if (caret !== null) target.setSelectionRange(start, start);
  target.dispatchEvent(new Event("input", { bubbles: true }));
}
