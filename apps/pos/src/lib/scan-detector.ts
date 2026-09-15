/**
 * Tells a barcode scanner's keystrokes apart from a person's by timing. A
 * scanner in keyboard mode types the whole code within a few milliseconds
 * per character and ends with Enter; a person cannot keep every gap that
 * short, let alone the one before Enter.
 *
 * Pure: it is fed key names and timestamps and says when a scan completed,
 * so it can be tested without a DOM. The hook (use-scanner.ts) feeds it the
 * page's keydown events.
 */
export interface ScanDetectorOptions {
  /**
   * Longest pause between two keys of one scan, in ms. USB and Bluetooth
   * scanners stay well under 30 ms per character; a fast typist needs
   * around 80 ms even on a run of digits.
   */
  maxGapMs: number;
  /**
   * Shortest code a scan can be. Anything shorter typed in a hurry (a
   * two-digit quantity and Enter) is taken as typing.
   */
  minLength: number;
}

export const DEFAULT_SCAN_DETECTOR: ScanDetectorOptions = {
  maxGapMs: 50,
  minLength: 3,
};

/** Keys a scanner presses around a character (Shift for uppercase). */
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph"]);

export interface ScanDetector {
  /**
   * Feeds one key (`KeyboardEvent.key`) pressed at `at` ms. Returns the code
   * when this key was the Enter that completed a scan, otherwise undefined.
   */
  feed(key: string, at: number): string | undefined;
  /** The burst in progress: characters typed without a pause so far. */
  readonly buffer: string;
  /** Forgets the burst in progress (e.g. after a chord or a repeat). */
  reset(): void;
}

export function createScanDetector(
  options: ScanDetectorOptions = DEFAULT_SCAN_DETECTOR,
): ScanDetector {
  let buffer = "";
  let last = Number.NEGATIVE_INFINITY;
  return {
    get buffer() {
      return buffer;
    },
    reset() {
      buffer = "";
    },
    feed(key, at) {
      if (MODIFIER_KEYS.has(key)) return undefined;
      const gap = at - last;
      last = at;
      if (key === "Enter") {
        const code = buffer;
        buffer = "";
        return code.length >= options.minLength && gap <= options.maxGapMs
          ? code
          : undefined;
      }
      // Named keys (Backspace, Tab, arrows…) are editing, never part of a code.
      if (key.length !== 1) {
        buffer = "";
        return undefined;
      }
      // A pause starts a new burst: slow typing before a scan stays out.
      buffer = gap <= options.maxGapMs ? buffer + key : key;
      return undefined;
    },
  };
}
