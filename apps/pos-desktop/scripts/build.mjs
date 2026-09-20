#!/usr/bin/env node
/**
 * Bundles the main process into dist/main.cjs and the preload script into
 * dist/preload.cjs (a sandboxed preload must be a single CommonJS file).
 * Everything but `electron` itself goes into the bundles (the workspace packages are raw TypeScript, and
 * a packaged app has no node_modules to resolve them from).
 *
 *   POS_URL             The POS the build opens (default: production).
 *   DESKTOP_UPDATE_URL  The electron-updater feed; empty means no auto-update.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const posUrl = process.env.POS_URL || "https://pos.sur.uno";
new URL(posUrl); // A typo should fail the build, not the cashier's morning.

await build({
  absWorkingDir: root,
  entryPoints: ["src/main.ts", "src/preload.ts"],
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  sourcemap: true,
  define: {
    __POS_URL__: JSON.stringify(posUrl),
    __UPDATE_URL__: JSON.stringify(process.env.DESKTOP_UPDATE_URL ?? ""),
  },
  logLevel: "info",
});
