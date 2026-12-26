const RETRY_MS = 5_000;
const PROBE_TIMEOUT_MS = 25_000;

/**
 * Retry while the offline page is visible. A slow connection may miss
 * several ticks, but it must never accumulate parallel version requests.
 */
export function retryUntilOnline(
  probe: (signal: AbortSignal) => Promise<boolean>,
  onOnline: () => void,
) {
  let active: AbortController | undefined;
  let deadline: NodeJS.Timeout | undefined;
  const timer = setInterval(check, RETRY_MS);

  function cancelProbe() {
    clearTimeout(deadline);
    active?.abort();
    active = undefined;
  }

  async function check() {
    if (active) return;
    const request = new AbortController();
    active = request;
    deadline = setTimeout(cancelProbe, PROBE_TIMEOUT_MS);
    try {
      const online = await probe(request.signal);
      if (!online || request.signal.aborted) return;
    } catch {
      return; // Still offline. The next tick will try again.
    } finally {
      // A late completion must not disturb a newer probe.
      if (active === request) {
        clearTimeout(deadline);
        active = undefined;
      }
    }
    clearInterval(timer);
    onOnline();
  }

  return () => {
    clearInterval(timer);
    cancelProbe();
  };
}
