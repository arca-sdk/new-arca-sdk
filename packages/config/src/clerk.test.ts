import { describe, expect, it } from "vitest";
import { clerkAuthorizedParties } from "./clerk.ts";

const web = { port: 4000 };
const pos = { port: 4001, defaultOrigin: "https://pos.example.com" };
const preview = {
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "dev",
  VERCEL_BRANCH_URL: "app-git-dev.example.com",
  VERCEL_PROJECT_PRODUCTION_URL: "app.example.com",
};

describe("Clerk authorized parties", () => {
  it("trusts the local server port only in development", () => {
    const dev = { NODE_ENV: "development" };
    expect(clerkAuthorizedParties(web, dev)).toEqual(["http://localhost:4000"]);
    expect(clerkAuthorizedParties(pos, { ...dev, PORT: "4100" })).toEqual([
      pos.defaultOrigin,
      "http://localhost:4100",
    ]);
    expect(clerkAuthorizedParties(pos, { PORT: "4100" })).toEqual([pos.defaultOrigin]);
  });

  it("adds the dev alias only to a dev preview", () => {
    expect(clerkAuthorizedParties(web, preview)).toEqual([
      "https://app.example.com",
      "https://app-git-dev.example.com",
    ]);
    expect(clerkAuthorizedParties(web, { ...preview, VERCEL_GIT_COMMIT_REF: "feature" }))
      .toEqual(["https://app.example.com"]);
    expect(clerkAuthorizedParties(pos, { ...preview, VERCEL_ENV: "production" }))
      .toEqual([pos.defaultOrigin]);
  });

  it("uses only the explicit deployment origin when set", () => {
    const origin = "https://custom.example.com";
    expect(clerkAuthorizedParties(pos, { ...preview, CLERK_APP_ORIGIN: origin })).toEqual([origin]);
  });

  it("rejects missing or inexact production origins", () => {
    expect(() => clerkAuthorizedParties(web, {})).toThrow("CLERK_APP_ORIGIN");
    for (const origin of ["http://app.example.com", "https://*.example.com", "https://app.example.com/login"]) {
      expect(() => clerkAuthorizedParties(web, { CLERK_APP_ORIGIN: origin })).toThrow();
    }
  });
});
