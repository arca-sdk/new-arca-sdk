/** Don't make the first render wait for monitoring, even on a busy register. */
export function whenIdle(start: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(start, { timeout: 3000 });
  } else {
    window.setTimeout(start, 1500);
  }
}
