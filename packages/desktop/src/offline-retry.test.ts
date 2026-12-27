import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { retryUntilOnline } from "./offline-retry.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("allows a slow probe to finish without starting overlapping requests", async () => {
  const probe = vi.fn(() => new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(true), 16_000);
  }));
  const online = vi.fn();
  retryUntilOnline(probe, online);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(online).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(online).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("retries a network error and a bad status before returning to the app", async () => {
  const probe = vi.fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const online = vi.fn();
  retryUntilOnline(probe, online);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(online).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(online).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("ignores late answers after the deadline and after the window leaves", async () => {
  const pending: { signal: AbortSignal; succeed: () => void }[] = [];
  const online = vi.fn();
  const stop = retryUntilOnline(
    (signal) => new Promise<boolean>((resolve) => {
      pending.push({ signal, succeed: () => resolve(true) });
    }),
    online,
  );
  await vi.advanceTimersByTimeAsync(35_000);
  expect(pending).toHaveLength(2);
  expect(pending[0]!.signal.aborted).toBe(true);
  pending[0]!.succeed();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(pending).toHaveLength(2);
  expect(pending[1]!.signal.aborted).toBe(false);
  stop();
  expect(pending[1]!.signal.aborted).toBe(true);
  pending[1]!.succeed();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(online).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
