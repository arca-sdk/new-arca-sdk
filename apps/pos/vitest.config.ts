import { defineConfig } from "vitest/config";

/**
 * Standalone vitest config so unit tests don't load vite.config.ts: the nitro
 * and TanStack Start plugins there are for serving the app and keep the vitest
 * process from exiting cleanly.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
