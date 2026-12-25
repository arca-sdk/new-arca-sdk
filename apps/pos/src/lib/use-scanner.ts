import { useEffect, useRef } from "react";
import { createScanDetector, DEFAULT_SCAN_DETECTOR } from "./scan-detector.ts";

/**
 * Hands every barcode scan on the page to `onScan`, wherever the focus is.
 *
 * A scanner in keyboard mode is just fast typing, so its characters land in
 * whatever has the focus before anything can tell them apart. The detector
 * recognises the burst by its timing on the trailing Enter; that Enter is
 * then swallowed so it submits nothing and the code goes to `onScan`.
 *
 * What happens to the characters depends on where they went:
 * - A text field (the scan field, the product search, the discount) takes
 *   them as typed; once the scan is recognised they are taken back out.
 * - Anything else (a closed Select trigger, whose typeahead would commit
 *   a matching item; a list; the page itself) cannot be undone, so its
 *   characters are held back until the burst is over: dropped when it was
 *   a scan, replayed in order when it was a person (typeahead, then, runs
 *   one gap late, which is imperceptible).
 *
 * Typing at a person's pace is never altered, and neither is a scan
 * field's own Enter handling for a code typed by hand.
 *
 * `onScan` also gets the element the scan landed in, with the scanned
 * characters already taken out: whatever the cashier had typed there before
 * the scan (a `3*` in the scan field) is what is left in it. Whether a scan
 * read there counts is up to `onScan`; the hook takes it either way, since
 * turned off it would let the scanner type into the field and its Enter
 * submit the form or press the button that has the focus.
 *
 * Only the hook enabled last takes the scans while it is on: a dialog that
 * reads codes of its own (the return of a ticket) gets them instead of the
 * register under it, which has them back once the dialog closes.
 */
export function useScanner(
  onScan: (code: string, target: EventTarget | null) => void,
  enabled = true,
) {
  const handler = useRef(onScan);
  useEffect(() => {
    handler.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    const self = {};
    listening.push(self);
    const detector = createScanDetector();
    let beforeScan: ReturnType<typeof rememberInput>;
    /** Characters withheld from a non-text target while a burst may be on. */
    let held: HeldKey[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;

    function flushHeld() {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      const replay = held;
      held = [];
      for (const { target, init } of replay) {
        target.dispatchEvent(new KeyboardEvent("keydown", init));
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      // Another hook took over the scanner (see `listening`).
      if (listening.at(-1) !== self) return;
      // Our own replays come back through here; they are already judged.
      if (!event.isTrusted || event.isComposing) return;
      // Chords are hotkeys and a held key is a person; neither is a scan.
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) {
        detector.reset();
        flushHeld();
        return;
      }
      const code = detector.feed(event.key, event.timeStamp);
      if (event.key.length === 1 && detector.buffer.length === 1) {
        beforeScan = rememberInput(event.target);
      }
      if (code !== undefined) {
        // Capture phase, so React and the hotkeys never see this Enter.
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(flushTimer);
        held = [];
        if (beforeScan?.field === event.target) {
          const { field, value, start, end } = beforeScan;
          beforeScan = undefined;
          field.setRangeText(value, 0, field.value.length);
          field.setSelectionRange(start, end);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          stripTyped(event.target, code);
        }
        handler.current(code, event.target);
        return;
      }
      if (detector.buffer.length === 0) beforeScan = undefined;
      if (isHoldable(event)) {
        event.preventDefault();
        event.stopPropagation();
        held.push({ target: event.target as EventTarget, init: eventInit(event) });
        clearTimeout(flushTimer);
        flushTimer = setTimeout(flushHeld, HOLD_MS);
        return;
      }
      // Any other key ends the burst: what was held was typed by a person.
      if (held.length > 0) flushHeld();
    }

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      clearTimeout(flushTimer);
      listening.splice(listening.indexOf(self), 1);
    };
  }, [enabled]);
}

/** The hooks that are on, in the order they were turned on; the last one takes the scans. */
const listening: object[] = [];

/**
 * How long a character aimed at a non-text target waits before it is taken
 * as typing: one scan gap, plus room for the event loop.
 */
const HOLD_MS = DEFAULT_SCAN_DETECTOR.maxGapMs + 20;

interface HeldKey {
  target: EventTarget;
  init: KeyboardEventInit;
}

/**
 * A printable key aimed at something that is not a text field. Space stays
 * out: it activates buttons as a default action, which a replay cannot do,
 * and no code contains one.
 */
function isHoldable(event: KeyboardEvent): boolean {
  return (
    event.key.length === 1 &&
    event.key !== " " &&
    event.target !== null &&
    !isTextTarget(event.target)
  );
}

/** An element that takes typed text: an input, a textarea, an editable. */
export function isTextTarget(target: EventTarget): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function eventInit(event: KeyboardEvent): KeyboardEventInit {
  return {
    key: event.key,
    code: event.code,
    shiftKey: event.shiftKey,
    location: event.location,
    bubbles: true,
    cancelable: true,
  };
}

/**
 * The first character replaces any selection before we know it's a scan.
 * The manual description needs that text back. The scan field deliberately
 * lets a scan replace the last product's selected code.
 */
function rememberInput(field: EventTarget | null) {
  if (!(field instanceof HTMLInputElement) || !field.hasAttribute("data-restore-on-scan")) {
    return;
  }
  const { value, selectionStart: start, selectionEnd: end } = field;
  if (start === null || end === null) return;
  return { field, value, start, end };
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
