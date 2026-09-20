import { describe, expect, it } from "vitest";
import {
  DEFAULT_WINDOW_STATE,
  isOnSomeDisplay,
  parseWindowState,
} from "./window-state.ts";

describe("parseWindowState", () => {
  it("falls back to the default for a missing or broken file", () => {
    expect(parseWindowState(null)).toEqual(DEFAULT_WINDOW_STATE);
    expect(parseWindowState("x")).toEqual(DEFAULT_WINDOW_STATE);
  });

  it("drops malformed bounds and clamps the zoom", () => {
    expect(
      parseWindowState({
        bounds: { x: 0, y: 0, width: "wide", height: 10 },
        maximized: false,
        zoomLevel: 40,
      }),
    ).toEqual({ bounds: null, maximized: false, fullScreen: false, zoomLevel: 7 });
  });
});

describe("isOnSomeDisplay", () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };

  it("accepts a window on the display", () => {
    expect(isOnSomeDisplay({ x: 100, y: 100, width: 800, height: 600 }, [display])).toBe(
      true,
    );
  });

  it("rejects a window left on a monitor that is gone", () => {
    expect(isOnSomeDisplay({ x: 2000, y: 100, width: 800, height: 600 }, [display])).toBe(
      false,
    );
  });
});
