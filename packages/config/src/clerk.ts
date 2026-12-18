/** Only trust origins from deployment configuration. Request hosts may be storefronts. */
export function clerkAuthorizedParties(
  { port, defaultOrigin }: { port: number; defaultOrigin?: string },
  env: Record<string, string | undefined> = process.env,
): string[] {
  const origins: string[] = [];
  const productionHost = env.VERCEL_PROJECT_PRODUCTION_URL;
  const origin =
    env.CLERK_APP_ORIGIN || defaultOrigin || (productionHost && `https://${productionHost}`);
  if (origin) origins.push(origin);

  // Only the dev branch gets a preview origin automatically.
  if (
    !env.CLERK_APP_ORIGIN &&
    env.VERCEL_ENV === "preview" &&
    env.VERCEL_GIT_COMMIT_REF === "dev" &&
    env.VERCEL_BRANCH_URL
  ) {
    origins.push(`https://${env.VERCEL_BRANCH_URL}`);
  }
  if (!origins.length && env.NODE_ENV !== "development") {
    throw new Error("Set CLERK_APP_ORIGIN to the app's exact HTTPS origin.");
  }
  for (const value of origins) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value || url.hostname.includes("*")) {
      throw new Error("Clerk requires an exact HTTPS origin without a path or trailing slash.");
    }
  }
  if (env.NODE_ENV === "development") {
    origins.push(`http://localhost:${env.PORT || port}`);
  }
  return origins;
}
