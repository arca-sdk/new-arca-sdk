export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How the window was left, to open it the same way next time. */
export interface WindowState {
  bounds: Bounds | null;
  maximized: boolean;
  fullScreen: boolean;
  zoomLevel: number;
}

export const DEFAULT_WINDOW_STATE: WindowState = {
  bounds: null,
  maximized: true,
  fullScreen: false,
  zoomLevel: 0,
};

/** Chromium's own range for the zoom level (25 % to 500 %). */
export const MIN_ZOOM_LEVEL = -7;
export const MAX_ZOOM_LEVEL = 7;

export function clampZoomLevel(level: number): number {
  return Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, level));
}

function isBounds(value: unknown): value is Bounds {
  if (typeof value !== "object" || value === null) return false;
  const bounds = value as Record<string, unknown>;
  return ["x", "y", "width", "height"].every((key) =>
    Number.isFinite(bounds[key]),
  );
}

/** The state in a saved file; anything malformed falls back to the default. */
export function parseWindowState(value: unknown): WindowState {
  if (typeof value !== "object" || value === null) return DEFAULT_WINDOW_STATE;
  const saved = value as Record<string, unknown>;
  return {
    bounds: isBounds(saved.bounds) ? saved.bounds : null,
    maximized:
      typeof saved.maximized === "boolean"
        ? saved.maximized
        : DEFAULT_WINDOW_STATE.maximized,
    fullScreen: saved.fullScreen === true,
    zoomLevel:
      typeof saved.zoomLevel === "number" && Number.isFinite(saved.zoomLevel)
        ? clampZoomLevel(saved.zoomLevel)
        : 0,
  };
}

/**
 * Whether enough of `bounds` lies on one of the displays to grab the window:
 * a register that lost its second monitor must not open off screen.
 */
export function isOnSomeDisplay(bounds: Bounds, displays: Bounds[]): boolean {
  const MIN_VISIBLE = 100;
  return displays.some((display) => {
    const width =
      Math.min(bounds.x + bounds.width, display.x + display.width) -
      Math.max(bounds.x, display.x);
    const height =
      Math.min(bounds.y + bounds.height, display.y + display.height) -
      Math.max(bounds.y, display.y);
    return width >= MIN_VISIBLE && height >= MIN_VISIBLE;
  });
}
