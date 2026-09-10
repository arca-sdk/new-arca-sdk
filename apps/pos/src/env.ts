import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

const serverProcessEnv: Record<string, string | undefined> =
  typeof process === "undefined" ? {} : process.env;

export const env = createEnv({
  server: {
    /**
     * Optional server-side override for the Convex deployment URL.
     * Falls back to VITE_CONVEX_URL when unset.
     */
    CONVEX_URL: z.url().optional(),

    /** Clerk backend API key, used by `clerkMiddleware()` and `auth()`. */
    CLERK_SECRET_KEY: z.string().min(1),

    /**
     * 32-byte AES-256-GCM key, base64 encoded, used to encrypt the ARCA
     * certificate and private key before they are stored in Convex. Generate
     * one with `openssl rand -base64 32`. Rotating it makes every stored
     * credential unreadable, so the affected users must re-upload them.
     */
    CONFIG_ENCRYPTION_KEY: z
      .string()
      .regex(
        /^[A-Za-z0-9+/]{43}=$/,
        "CONFIG_ENCRYPTION_KEY must be a base64-encoded 32-byte key (openssl rand -base64 32)",
      ),
  },

  /**
   * The prefix that client-side variables must have. This is enforced both at
   * a type-level and at runtime.
   */
  clientPrefix: "VITE_",

  client: {
    VITE_CONVEX_URL: z.url(),
    /**
     * The deployment's HTTP actions host (…convex.site), written by
     * `npx convex dev`; only used to show the webhook URL in Configuración.
     */
    VITE_CONVEX_SITE_URL: z.url().optional(),
    VITE_CLERK_PUBLISHABLE_KEY: z.string().min(1),
  },

  /**
   * What object holds the environment variables at runtime. Vite exposes
   * client vars on `import.meta.env`; server-only vars live on `process.env`.
   */
  runtimeEnv: {
    ...import.meta.env,
    CONVEX_URL: serverProcessEnv.CONVEX_URL,
    CLERK_SECRET_KEY: serverProcessEnv.CLERK_SECRET_KEY,
    CONFIG_ENCRYPTION_KEY: serverProcessEnv.CONFIG_ENCRYPTION_KEY,
  },

  emptyStringAsUndefined: true,
});
