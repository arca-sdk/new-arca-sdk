import { execSync } from "node:child_process";
import { defineConfig, loadEnv, type UserConfigExport } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

export interface AppConfigOptions {
  /**
   * Port the dev server listens on when `PORT` is not set. `PORT` (from the
   * shell or the app's `.env*` files) wins, which is how each git worktree
   * runs its own copy of an app without colliding with the main checkout —
   * see `scripts/worktree-setup.mjs`.
   */
  port: number;
}

/**
 * The Vite config every TanStack Start app in the monorepo shares, so the
 * plugin set — and its order, which matters: tanstackStart() must run before
 * nitro() and viteReact() — is written down exactly once.
 *
 * It also stamps the build with a version (`__APP_VERSION__`, read through
 * `APP_VERSION` in `@arca-sdk/ui/lib/app-update`) so a running page can
 * tell whether the server has moved on to a newer deploy.
 *
 * React Compiler memoizes the components and hooks of the client bundle,
 * including the ones the apps import from the workspace packages. It skips,
 * without a word, any component that breaks the Rules of React; the `react`
 * rules of `pnpm lint` point those out. The SSR render runs uncompiled, which
 * only costs it the memoization it would not use anyway. `@babel/core` stays
 * on 7: babel-plugin-react-compiler 1.0 reads Babel 7's AST, and under Babel 8
 * it skips every component that gives a destructured prop a default
 * (`{ variant = "default" }`), most of `@arca-sdk/ui` among them, while the
 * build still succeeds.
 *
 * One rule the apps' package.json files follow because of this build: a
 * dependency of a workspace package (`@arca-sdk/ui` and its `@base-ui/react`)
 * that is CommonJS and requires `react` at runtime must also be declared by
 * the app itself. Vite decides what the SSR bundle leaves external by
 * resolving each package from the app's root, so one that only lives under
 * `packages/ui/node_modules` gets inlined while `react` stays external; the
 * inlined CommonJS then keeps a runtime `require("react")` that the deployed
 * function cannot satisfy, since nitro bundles react instead of shipping
 * `node_modules`. Declared by the app, the package is resolvable from the
 * root, stays external, and nitro bundles it with react wired in.
 */
export function defineAppConfig({ port }: AppConfigOptions): UserConfigExport {
  return defineConfig(({ mode }) => {
    const resolvedPort = resolveDevPort(mode, port);
    // Server code (see each app's src/start.ts) derives the origin Clerk must
    // trust from the same variable, so keep it visible in this process.
    process.env.PORT = String(resolvedPort);
    return {
      resolve: { tsconfigPaths: true },
      define: { __APP_VERSION__: JSON.stringify(resolveAppVersion()) },
      plugins: [
        tanstackStart(),
        nitro(),
        viteReact(),
        babel({
          presets: [
            reactCompilerPreset({
              // Without this check the compiler memoizes a `Date.now()` read
              // during render like any other value, so a list left open past
              // midnight would keep calling yesterday "today"; with it, such
              // a component is skipped and keeps rendering as it did before.
              environment: { validateNoImpureFunctionsInRender: true },
            }),
          ],
        }),
        tailwindcss(),
      ],
      server: {
        port: resolvedPort,
        // Drifting to a free port would leave Clerk rejecting every request
        // from the new origin; fail loudly instead.
        strictPort: true,
      },
    };
  });
}

function resolveDevPort(mode: string, fallback: number): number {
  const raw = process.env.PORT ?? loadEnv(mode, process.cwd(), "").PORT;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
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
