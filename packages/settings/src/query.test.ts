import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { seedSettings, settingsQuery } from "./query.ts";

const session = {
  userId: "one",
  sessionId: "first",
  orgId: "shop",
  orgRole: "org:admin",
};

afterEach(() => {
  vi.useRealTimers();
});

it("shares a recent server read across pages, then honors save and expiry", async () => {
  vi.useFakeTimers();
  const queryClient = new QueryClient();
  const read = vi.fn(async () => ({ configured: false }));
  const options = settingsQuery(session, read);
  await seedSettings({ queryClient, session }, read);
  await queryClient.fetchQuery(options);
  expect(read).toHaveBeenCalledTimes(1);
  await queryClient.invalidateQueries({ queryKey: ["settings"] });
  await queryClient.fetchQuery(options);
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(30_001);
  await queryClient.fetchQuery(options);
  expect(read).toHaveBeenCalledTimes(3);
});

it("keeps the public view scoped to a request, session, shop and role", async () => {
  const queryClient = new QueryClient();
  const read = async () => ({ configured: true });
  await seedSettings({ queryClient, session }, read);
  expect(new QueryClient().getQueryData(settingsQuery(session, read).queryKey)).toBeUndefined();
  for (const changed of [
    { userId: "two" },
    { sessionId: "other" },
    { orgId: "second" },
    { orgRole: "org:member" },
  ]) {
    const options = settingsQuery({ ...session, ...changed }, read);
    expect(queryClient.getQueryData(options.queryKey)).toBeUndefined();
  }
  expect(settingsQuery(undefined, read).enabled).toBe(false);
});

it("falls back on failure and never lets a late server read replace new data", async () => {
  vi.useFakeTimers();
  const queryClient = new QueryClient();
  const context = { queryClient, session };
  await seedSettings(context, async () => {
    throw new Error("offline");
  });
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  const slow = new Promise<{ configured: boolean }>((resolve) => {
    setTimeout(() => resolve({ configured: false }), 800);
  });
  const load = seedSettings(context, () => slow);
  await vi.advanceTimersByTimeAsync(351);
  await load;
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  const { queryKey } = settingsQuery(session, () => slow);
  queryClient.setQueryData(queryKey, { configured: true });
  await vi.advanceTimersByTimeAsync(500);
  expect(queryClient.getQueryData(queryKey)).toEqual({ configured: true });
});
