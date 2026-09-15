import { describe, expect, it } from "vitest";
import { createScanDetector, type ScanDetector } from "./scan-detector.ts";

/** Feeds `text` then Enter, `gapMs` apart, starting at `from`. */
function type(
  detector: ScanDetector,
  text: string,
  gapMs: number,
  from = 1000,
): string | undefined {
  let at = from;
  let result: string | undefined;
  for (const key of [...text, "Enter"]) {
    result = detector.feed(key, at);
    at += gapMs;
  }
  return result;
}

describe("createScanDetector", () => {
  it("returns the code when a burst ends with Enter at scanner speed", () => {
    expect(type(createScanDetector(), "7790895000997", 5)).toBe(
      "7790895000997",
    );
  });

  it("ignores typing at a person's pace", () => {
    expect(type(createScanDetector(), "7790895000997", 120)).toBeUndefined();
  });

  it("ignores a burst shorter than a code", () => {
    expect(type(createScanDetector(), "12", 5)).toBeUndefined();
  });

  it("ignores a burst whose Enter comes late", () => {
    const detector = createScanDetector();
    let at = 1000;
    for (const key of "12345") {
      detector.feed(key, at);
      at += 5;
    }
    expect(detector.feed("Enter", at + 500)).toBeUndefined();
  });

  it("keeps slow typing before the scan out of the code", () => {
    const detector = createScanDetector();
    detector.feed("y", 0);
    detector.feed("e", 150);
    expect(type(detector, "5678", 5, 1000)).toBe("5678");
  });

  it("lets Shift through, so uppercase letters read as one burst", () => {
    const detector = createScanDetector();
    const keys = ["Shift", "A", "Shift", "B", "1", "2", "Enter"];
    let result: string | undefined;
    keys.forEach((key, index) => {
      result = detector.feed(key, 1000 + index * 4);
    });
    expect(result).toBe("AB12");
  });

  it("drops the burst on an editing key", () => {
    const detector = createScanDetector();
    detector.feed("1", 1000);
    detector.feed("2", 1005);
    detector.feed("Backspace", 1010);
    expect(detector.buffer).toBe("");
    detector.feed("3", 1015);
    detector.feed("4", 1020);
    expect(detector.feed("Enter", 1025)).toBeUndefined();
  });

  it("recognises scans back to back and leaves nothing behind", () => {
    const detector = createScanDetector();
    expect(type(detector, "1234", 5, 1000)).toBe("1234");
    expect(detector.buffer).toBe("");
    expect(type(detector, "5678", 5, 1030)).toBe("5678");
    expect(detector.buffer).toBe("");
  });

  it("forgets the burst on reset", () => {
    const detector = createScanDetector();
    detector.feed("1", 1000);
    detector.feed("2", 1005);
    detector.reset();
    expect(detector.buffer).toBe("");
  });
});
