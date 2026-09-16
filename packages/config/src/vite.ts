import { defineConfig, loadEnv, type UserConfigExport } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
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
 */
export function defineAppConfig({ port }: AppConfigOptions): UserConfigExport {
  return defineConfig(({ mode }) => {
    const resolvedPort = resolveDevPort(mode, port);
    // Server code (see each app's src/start.ts) derives the origin Clerk must
    // trust from the same variable, so keep it visible in this process.
    process.env.PORT = String(resolvedPort);
    return {
      resolve: { tsconfigPaths: true },
      plugins: [tanstackStart(), nitro(), viteReact(), tailwindcss()],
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
