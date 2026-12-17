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
// A typo should fail the build, not the cashier's morning; and an installer
// must not be buildable around anything but HTTPS (the shell checks again).
const { protocol, hostname } = new URL(posUrl);
const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
if (protocol !== "https:" && !(protocol === "http:" && isLocal)) {
  throw new Error(`POS_URL must be https:// (or http:// on localhost), got ${posUrl}`);
}

const updateUrl = process.env.DESKTOP_UPDATE_URL ?? "";
if (updateUrl !== "" && new URL(updateUrl).protocol !== "https:") {
  throw new Error(`DESKTOP_UPDATE_URL must be https://, got ${updateUrl}`);
}

await build({
  absWorkingDir: root,
  entryPoints: ["src/main.ts", "src/preload.ts"],
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  // Electron 45 embeds Node 24 even when the build runs on Node 26.
  target: "node24",
  external: ["electron"],
  sourcemap: true,
  define: {
    __POS_URL__: JSON.stringify(posUrl),
    __UPDATE_URL__: JSON.stringify(updateUrl),
  },
  logLevel: "info",
});
