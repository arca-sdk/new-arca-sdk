/**
 * Tells Convex which JWTs to trust. `CLERK_FRONTEND_API_URL` is the Clerk
 * Frontend API URL (e.g. https://verb-noun-00.clerk.accounts.dev) and must be
 * set on the deployment itself:
 *
 *   npx convex env set CLERK_FRONTEND_API_URL https://...
 */
/** Convex exposes deployment env vars on `process.env`, without Node's types. */
declare const process: { env: Record<string, string | undefined> };

export default {
  providers: [
    {
      domain: process.env.CLERK_FRONTEND_API_URL,
      applicationID: "convex",
    },
  ],
};
