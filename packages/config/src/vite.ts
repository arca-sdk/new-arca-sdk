import { execSync } from "node:child_process";
import { defineConfig, type UserConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

/**
 * The Vite config every TanStack Start app in the monorepo shares, so the
 * plugin set — and its order, which matters: tanstackStart() must run before
 * nitro() and viteReact() — is written down exactly once.
 *
 * It also stamps the build with a version (`__APP_VERSION__`, read through
 * `APP_VERSION` in `@arca-sdk/ui/lib/app-update`) so a running page can
 * tell whether the server has moved on to a newer deploy.
 */
export function defineAppConfig(): UserConfig {
  return defineConfig({
    resolve: { tsconfigPaths: true },
    define: { __APP_VERSION__: JSON.stringify(resolveAppVersion()) },
    plugins: [tanstackStart(), nitro(), viteReact(), tailwindcss()],
  });
}

/**
 * The identity of this build: the short git commit, which names the code
 * that went out and is the same for the client and server halves of one
 * build. Vercel builds from a checkout without `.git`, so its commit env var
 * comes first; a tree without git at all (some CI) falls back to the build
 * time, which at least differs between two builds.
 */
export function resolveAppVersion(): string {
  const vercelSha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (vercelSha) return vercelSha.slice(0, 7);
  try {
    return execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  }
}
