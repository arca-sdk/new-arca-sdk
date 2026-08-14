import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  server: {
    /**
     * Optional server-side override for the Convex deployment URL.
     * Falls back to VITE_CONVEX_URL when unset.
     */
    CONVEX_URL: z.url().optional(),
  },

  /**
   * The prefix that client-side variables must have. This is enforced both at
   * a type-level and at runtime.
   */
  clientPrefix: "VITE_",

  client: {
    VITE_CONVEX_URL: z.url(),
  },

  /**
   * What object holds the environment variables at runtime. Vite exposes
   * client vars on `import.meta.env`; server-only vars live on `process.env`.
   */
  runtimeEnv: {
    ...import.meta.env,
    CONVEX_URL:
      typeof process === "undefined" ? undefined : process.env.CONVEX_URL,
  },

  emptyStringAsUndefined: true,
});
