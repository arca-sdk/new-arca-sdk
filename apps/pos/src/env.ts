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

    /**
     * Shared with the Convex deployment (set the same value there with
     * `npx convex env set STORE_SERVER_SECRET …`): it authorizes the calls
     * the online store makes without a signed-in user, placing an order and
     * recording its payment (see convex/storeServer.ts). Generate one with
     * `openssl rand -base64 32`. Optional so the register keeps working
     * where the store is not set up; checkout fails without it.
     */
    STORE_SERVER_SECRET: z.string().min(32).optional(),

    /**
     * Vercel Blob read-write token for the product pictures of the online
     * store. Vercel sets it when a Blob store is connected to the project;
     * `@vercel/blob` reads it from the environment itself. Optional: without
     * it pictures cannot be uploaded and the rest works.
     */
    BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  },

  /**
   * The prefix that client-side variables must have. This is enforced both at
   * a type-level and at runtime.
   */
  clientPrefix: "VITE_",

  client: {
    VITE_CONVEX_URL: z.url(),
    VITE_CLERK_PUBLISHABLE_KEY: z.string().min(1),
    VITE_POSTHOG_KEY: z.string().trim().min(1).optional(),
    VITE_POSTHOG_HOST: z.url().optional(),
    VITE_SENTRY_DSN: z.url().optional(),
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
    STORE_SERVER_SECRET: serverProcessEnv.STORE_SERVER_SECRET,
    BLOB_READ_WRITE_TOKEN: serverProcessEnv.BLOB_READ_WRITE_TOKEN,
  },

  emptyStringAsUndefined: true,
});
