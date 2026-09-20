#!/usr/bin/env node
/**
 * Runs the shell from the checkout. The Electron binary is not downloaded by
 * `pnpm install` (see `allowBuilds` in pnpm-workspace.yaml), so CI and the web
 * deploys never pay for it; the first start fetches it.
 *
 * Opens the local POS by default, on the port of this checkout's
 * apps/pos/.env.local. `POS_URL=https://pos.sur.uno pnpm start` opens another.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const electronDir = path.dirname(require.resolve("electron/package.json"));

if (!fs.existsSync(path.join(electronDir, "path.txt"))) {
  console.log("Descargando Electron (solo la primera vez)…");
  const { status } = spawnSync(process.execPath, [path.join(electronDir, "install.js")], {
    stdio: "inherit",
  });
  if (status !== 0) process.exit(status ?? 1);
}

function localPosUrl() {
  let port = "4001";
  try {
    const env = fs.readFileSync(path.join(root, "..", "pos", ".env.local"), "utf8");
    port = env.match(/^PORT=(\d+)/m)?.[1] ?? port;
  } catch {
    // No .env.local: the default port.
  }
  return `http://localhost:${port}`;
}

const env = { ...process.env, POS_URL: process.env.POS_URL || localPosUrl() };
// Terminals inside Electron apps (VS Code and the like) leak this, and with it
// the binary runs the bundle as plain Node, without the `electron` module.
delete env.ELECTRON_RUN_AS_NODE;

const electron = require("electron");
const child = spawn(electron, [root, ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});
child.on("exit", (code) => process.exit(code ?? 0));
