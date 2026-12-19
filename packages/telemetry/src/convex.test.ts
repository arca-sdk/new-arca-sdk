import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vitest";
import { checkHealth, reportingErrors } from "./convex";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("preserves the action failure even when Sentry is down, and skips expected answers", async () => {
  const send = vi.fn().mockRejectedValue(new Error("Offline"));
  vi.stubGlobal("fetch", send);
  vi.stubEnv("SENTRY_DSN", "https://test@example.org/42");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const run = reportingErrors("pos", "billing.cancel", async (error: Error) => {
    throw error;
  });
  const expected = new ConvexError("Already canceled");
  await expect(run(expected)).rejects.toBe(expected);
  expect(send).not.toHaveBeenCalled();
  const error = new Error("private payment details");
  await expect(run(error)).rejects.toBe(error);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][1].body).not.toContain("private");
  vi.stubEnv("SENTRY_DSN", undefined);
  await expect(run(error)).rejects.toBe(error);
  expect(send).toHaveBeenCalledOnce();
});

it("checks in with an error if the invoice query fails", async () => {
  const send = vi.fn().mockResolvedValue(new Response("ok"));
  vi.stubEnv("SENTRY_DSN", "https://test@example.org/42");
  vi.stubGlobal("fetch", send);
  const failure = new Error("Query failed");
  await expect(
    checkHealth("web", async () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(send.mock.calls[0][1].body).toContain('"status":"error"');
});
