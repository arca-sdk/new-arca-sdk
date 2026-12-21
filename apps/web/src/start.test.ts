import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startInstance } from "./start";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CLERK_APP_ORIGIN", undefined);
  vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", undefined);
  vi.stubEnv("VERCEL_BRANCH_URL", undefined);
});

afterEach(() => vi.unstubAllEnvs());

it("loads hydration options without server-only Clerk configuration", async () => {
  vi.stubEnv("SSR", false);
  const options = await startInstance.getOptions();
  expect(options.requestMiddleware).toEqual([]);
});

it("still requires a trusted Clerk origin on the production server", () => {
  vi.stubEnv("SSR", true);
  expect(() => startInstance.getOptions()).toThrow("CLERK_APP_ORIGIN");
});
