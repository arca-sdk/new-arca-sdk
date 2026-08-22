import { defineConfig } from "vitest/config";

/**
 * Standalone vitest config for the apps, so unit tests don't load
 * vite.config.ts: the nitro and TanStack Start plugins there are for serving
 * the app and keep the vitest process from exiting cleanly.
 */
export const appVitestConfig = defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
