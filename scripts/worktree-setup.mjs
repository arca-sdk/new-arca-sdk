#!/usr/bin/env node
/**
 * Prepares a git worktree so `pnpm dev` works in it side by side with the main
 * checkout (and with other worktrees), without sharing ports or data:
 *
 *   1. Copies every app's `.env.local` (Clerk keys, encryption key, …) from
 *      the main checkout.
 *   2. Copies each app's local Convex deployment (SQLite database + file
 *      storage) with a consistent SQLite backup, so the catalog, ARCA config
 *      and history are there from the first run — then gives the copy its own
 *      deployment name, admin key and ports so it never collides with the
 *      backend of the main checkout or of another worktree. Ports already
 *      given to another worktree are skipped even when it is not running.
 *   3. Picks a Vite port per app the same way and writes it as `PORT` to
 *      `.env.local`; `@arca-sdk/config/vite` and each app's `src/start.ts`
 *      honour it, so Clerk trusts the new localhost origin.
 *   4. Boots the copied deployment once to set `CLERK_FRONTEND_API_URL` on it
 *      (derived from the publishable key), then shuts it down.
 *
 * Usage (from anywhere inside the worktree):
 *
 *   pnpm worktree:setup [app ...] [--force] [--no-install] [--skip-clerk]
 *                       [--from <main checkout>]
 *
 *   app          Apps to set up (default: every app that has a `.env.local`
 *                in the main checkout).
 *   --force      Replace `.env.local` and the Convex state even if the
 *                worktree already has them.
 *   --no-install Do not run `pnpm install`; node_modules must already exist.
 *   --skip-clerk Do not boot the deployment to set CLERK_FRONTEND_API_URL.
 *   --from <dir> Main checkout to copy from (default: the worktree's
 *                `git rev-parse --git-common-dir` parent).
 */

import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

const CONVEX_STATE_DIR = path.join(".convex", "local", "default");
const CLERK_ENV_VAR = "CLERK_FRONTEND_API_URL";
/** Where `convex dev` caches the backend binaries it downloads. */
const CONVEX_BINARIES_DIR = path.join(os.homedir(), ".cache", "convex", "binaries");
const MAX_SLOTS = 60;
/**
 * Loopback ports the setup lock listens on (see acquireLock): above every
 * port a slot can hand out and below the ephemeral range that outgoing
 * connections borrow ports from (32768+ on Linux, 49152+ on macOS/Windows).
 */
const LOCK_PORTS = { first: 31000, count: 1000 };
const LOCK_GREETING = "arca-sdk worktree-setup";
const LOCK_GREETING_LINE = new RegExp(`^${LOCK_GREETING} (\\d+)\\n`);

main().catch((error) => {
  console.error(`\n✖ ${error.message}`);
  process.exit(1);
});

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const worktreeRoot = git(["rev-parse", "--show-toplevel"]);
  const mainRoot = options.from ?? path.dirname(path.resolve(git(["rev-parse", "--git-common-dir"])));

  if (path.resolve(mainRoot) === path.resolve(worktreeRoot)) {
    throw new Error(
      `${worktreeRoot} is the main checkout, not a worktree. Run this from a worktree, or pass --from <main checkout>.`,
    );
  }
  for (const dir of [mainRoot, worktreeRoot]) {
    if (!fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      throw new Error(`${dir} does not look like the arca-sdk repo root.`);
    }
  }

  const slug = worktreeSlug(worktreeRoot);
  console.log(`Main checkout: ${mainRoot}`);
  console.log(`Worktree:      ${worktreeRoot} (slug "${slug}")\n`);

  const apps = resolveApps(mainRoot, worktreeRoot, options.apps);
  if (apps.length === 0) {
    throw new Error("No app has a .env.local in the main checkout; nothing to copy.");
  }

  if (!fs.existsSync(path.join(worktreeRoot, "node_modules"))) {
    if (options.install) {
      console.log("▸ pnpm install (node_modules is missing)");
      execFileSync("pnpm", ["install", "--prefer-offline"], { cwd: worktreeRoot, stdio: "inherit" });
      console.log();
    } else {
      throw new Error("`--no-install` requires node_modules: run `pnpm install` first or omit the flag.");
    }
  }

  // Convex bundles the apps' functions from the built output of @arca-sdk/*
  // (`dist/`), which a fresh worktree does not have yet.
  console.log(`▸ building workspace dependencies of ${apps.map((a) => a.name).join(", ")}`);
  execFileSync("pnpm", ["exec", "turbo", "run", "build", ...apps.map((a) => `--filter=${a.name}^...`)], {
    cwd: worktreeRoot,
    stdio: "inherit",
  });
  console.log();

  copyRootEnv(mainRoot, worktreeRoot, options.force);

  // Held from reading the ports other checkouts have until this worktree's
  // own are written: two setups running at once would otherwise both see the
  // same free slot and take it.
  const releaseLock = await acquireLock(path.resolve(git(["rev-parse", "--git-common-dir"])));
  const results = [];
  try {
    const claimed = claimedPorts(worktreeRoot);
    const slot = await pickSlot(slug, apps, worktreeRoot, claimed);
    for (const app of apps) {
      results.push(await setupApp({ app, slot, slug, mainRoot, worktreeRoot, options, claimed }));
    }
  } finally {
    await releaseLock();
  }

  console.log("\nReady. Each app now has its own ports and Convex deployment:\n");
  for (const result of results) {
    console.log(`  ${result.name.padEnd(12)} app http://localhost:${result.appPort}   convex http://127.0.0.1:${result.cloudPort}   (${result.deploymentName})`);
  }
  console.log("\nStart one with, e.g.:  pnpm --filter " + results[0].name + " dev");
  const pending = results.filter((r) => r.clerkCommand);
  if (pending.length > 0) {
    console.log("\nStill needed once `pnpm dev` is running (Convex backend up):");
    for (const r of pending) console.log(`  cd apps/${r.name} && ${r.clerkCommand}`);
  }
}

// ---------------------------------------------------------------------------
// Per-app setup

async function setupApp({ app, slot, slug, mainRoot, worktreeRoot, options, claimed }) {
  const { name } = app;
  const sourceDir = path.join(mainRoot, "apps", name);
  const targetDir = path.join(worktreeRoot, "apps", name);
  console.log(`▸ ${name}`);

  // 1. .env.local ------------------------------------------------------------
  const sourceEnvPath = path.join(sourceDir, ".env.local");
  const targetEnvPath = path.join(targetDir, ".env.local");
  const sourceEnvText = fs.readFileSync(sourceEnvPath, "utf8");
  const sourceEnv = parseEnv(sourceEnvText);

  // 2. Convex state ------------------------------------------------------------
  const sourceState = path.join(sourceDir, CONVEX_STATE_DIR);
  const targetState = path.join(targetDir, CONVEX_STATE_DIR);
  const sourceConfig = readJson(path.join(sourceState, "config.json"));
  let wroteState = false;

  // config.json (backend ports, deployment name) and .env.local (the URLs the
  // app dials, PORT) describe one setup. Whatever survives a re-run dictates
  // the values for whatever gets (re)generated, so they can never point at
  // different backends.
  const keptConfig = options.force ? null : readJson(path.join(targetState, "config.json"));
  const keptEnv = options.force || !fs.existsSync(targetEnvPath) ? null : parseEnv(fs.readFileSync(targetEnvPath, "utf8"));
  const kept = keptConfig
    ? { deploymentName: keptConfig.deploymentName, cloud: keptConfig.ports?.cloud, site: keptConfig.ports?.site, app: Number(keptEnv?.PORT) }
    : keptEnv
      ? { deploymentName: keptEnv.CONVEX_DEPLOYMENT?.replace(/^anonymous:/, ""), cloud: urlPort(keptEnv.VITE_CONVEX_URL), site: urlPort(keptEnv.VITE_CONVEX_SITE_URL), app: Number(keptEnv.PORT) }
      : {};
  const fresh = portsFor(slot, app);
  const ports = { app: kept.app || fresh.app, cloud: kept.cloud || fresh.cloud, site: kept.site || fresh.site };
  // Fresh ports never clash (pickSlot skips claimed ones), but kept ones may
  // predate that check or come from a .env.local copied by hand.
  const clashes = [ports.app, ports.cloud, ports.site].filter((port) => claimed.has(port));
  if (clashes.length > 0) {
    const owners = [...new Set(clashes.map((port) => claimed.get(port)))].join(", ");
    console.log(
      `  ⚠ Port(s) ${clashes.join(", ")} also belong to ${owners}, so the two cannot run at the same time. ` +
        "Rerun with --force to move this worktree to free ports (it copies .env.local and the Convex data again).",
    );
  }
  let deploymentName = kept.deploymentName || sourceConfig?.deploymentName || `anonymous-${name}`;

  if (keptConfig) {
    console.log(`  · Convex state already present (${deploymentName}); keeping it. Use --force to replace.`);
  } else if (sourceConfig === null) {
    console.log("  · The main checkout has no local Convex deployment for this app; `pnpm dev` will create an empty one.");
  } else {
    fs.rmSync(targetState, { recursive: true, force: true });
    fs.mkdirSync(targetState, { recursive: true });
    fs.writeFileSync(path.join(path.dirname(path.dirname(targetState)), ".gitignore"), "/*\n");

    const sourceDb = path.join(sourceState, "convex_local_backend.sqlite3");
    if (fs.existsSync(sourceDb)) {
      await backupSqlite(sourceDb, path.join(targetState, "convex_local_backend.sqlite3"));
    }
    const sourceStorage = path.join(sourceState, "convex_local_storage");
    if (fs.existsSync(sourceStorage)) {
      fs.cpSync(sourceStorage, path.join(targetState, "convex_local_storage"), { recursive: true });
    }

    const credentials = renameDeployment(sourceConfig, kept.deploymentName || `anonymous-${name}-${slug}`);
    deploymentName = credentials.deploymentName;
    const config = {
      ...sourceConfig,
      ports: { cloud: ports.cloud, site: ports.site },
      adminKey: credentials.adminKey,
      instanceSecret: credentials.instanceSecret,
      deploymentName,
    };
    fs.writeFileSync(path.join(targetState, "config.json"), JSON.stringify(config));
    wroteState = true;
    console.log(`  · Convex data copied as deployment ${deploymentName} on ports ${ports.cloud}/${ports.site}`);
  }

  // Write .env.local after the deployment name is final.
  if (keptEnv) {
    console.log("  · .env.local already present; keeping it. Use --force to replace.");
  } else {
    let text = sourceEnvText;
    text = setEnvVar(text, "CONVEX_DEPLOYMENT", `anonymous:${deploymentName}`);
    text = setEnvVar(text, "VITE_CONVEX_URL", `http://127.0.0.1:${ports.cloud}`);
    text = setEnvVar(text, "VITE_CONVEX_SITE_URL", `http://127.0.0.1:${ports.site}`);
    text = setEnvVar(text, "PORT", String(ports.app), "# Dev server port for this worktree (see scripts/worktree-setup.mjs)");
    fs.writeFileSync(targetEnvPath, text);
    console.log(`  · .env.local written (PORT=${ports.app})`);
  }
  const { app: appPort, cloud: cloudPort } = ports;

  // 3. CLERK_FRONTEND_API_URL on the copied deployment ------------------------
  let clerkCommand = null;
  const frontendApiUrl = clerkFrontendApiUrl(sourceEnv.VITE_CLERK_PUBLISHABLE_KEY);
  if (frontendApiUrl === null) {
    console.log("  · No Clerk publishable key in .env.local; skipping CLERK_FRONTEND_API_URL.");
  } else if (!wroteState) {
    console.log("  · Convex state unchanged; not touching CLERK_FRONTEND_API_URL.");
  } else if (options.skipClerk || !fs.existsSync(path.join(worktreeRoot, "node_modules"))) {
    clerkCommand = `pnpm convex env set ${CLERK_ENV_VAR} ${frontendApiUrl}`;
    console.log(`  · Skipping the Clerk step; run later: ${clerkCommand}`);
  } else {
    console.log(`  · Booting the deployment once to set ${CLERK_ENV_VAR}=${frontendApiUrl} …`);
    try {
      await withConvexBackend({ appDir: targetDir, cloudPort, deploymentName, backendVersion: sourceConfig.backendVersion }, () => {
        execFileSync("pnpm", ["exec", "convex", "env", "set", CLERK_ENV_VAR, frontendApiUrl], {
          cwd: targetDir,
          stdio: ["ignore", "inherit", "inherit"],
        });
      });
      console.log(`  · ${CLERK_ENV_VAR} set.`);
    } catch (error) {
      clerkCommand = `pnpm convex env set ${CLERK_ENV_VAR} ${frontendApiUrl}`;
      console.log(`  ⚠ Could not set ${CLERK_ENV_VAR} automatically: ${error.message}`);
    }
  }

  return { name, appPort, cloudPort, deploymentName, clerkCommand };
}

/**
 * Gives the copied deployment its own name and admin key (the key is an HMAC
 * of the instance name, so a rename needs the backend's `keygen`). Falls back
 * to the source credentials when no cached backend binary can sign a new one;
 * the copy still gets its own ports, so it never collides with the original.
 */
function renameDeployment(sourceConfig, deploymentName) {
  const binary = findBackendBinary(sourceConfig.backendVersion);
  if (binary === null) {
    console.log("  ⚠ No cached Convex backend binary; keeping the original deployment name and admin key.");
    return {
      deploymentName: sourceConfig.deploymentName,
      adminKey: sourceConfig.adminKey,
      instanceSecret: sourceConfig.instanceSecret,
    };
  }
  const instanceSecret = sourceConfig.instanceSecret;
  const adminKey = execFileSync(
    binary,
    ["keygen", "admin-key", "--instance-name", deploymentName, "--instance-secret", instanceSecret],
    { encoding: "utf8" },
  ).trim();
  return { deploymentName, adminKey, instanceSecret };
}

function findBackendBinary(preferredVersion) {
  const exe = process.platform === "win32" ? "convex-local-backend.exe" : "convex-local-backend";
  const candidates = [];
  if (preferredVersion) candidates.push(preferredVersion);
  if (fs.existsSync(CONVEX_BINARIES_DIR)) {
    candidates.push(...fs.readdirSync(CONVEX_BINARIES_DIR).sort().reverse());
  }
  for (const version of candidates) {
    const file = path.join(CONVEX_BINARIES_DIR, version, exe);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/**
 * Runs `convex dev` in the app until its first push has finished, executes
 * `task`, then shuts the whole process group down (SIGINT is what the CLI
 * listens to for a clean stop; it takes the backend with it).
 *
 * The backend version is pinned to the one the data was copied from: the CLI
 * would otherwise upgrade the deployment (export, swap binaries, import) on
 * this boot, and a backend answering on the port does not mean that dance is
 * over. The user's own `pnpm dev` performs the upgrade, exactly as it would
 * in the main checkout.
 */
async function withConvexBackend({ appDir, cloudPort, deploymentName, backendVersion }, task) {
  const args = ["exec", "convex", "dev", "--typecheck", "disable", "--tail-logs", "disable"];
  if (backendVersion) args.push("--local-backend-version", backendVersion);
  const child = spawn("pnpm", args, {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  let done = false;
  exited.then(() => (done = true));

  const stop = async () => {
    if (!done) {
      try {
        process.kill(-child.pid, "SIGINT");
      } catch {
        child.kill("SIGINT");
      }
      await Promise.race([exited, sleep(15_000)]);
      if (!done) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      }
    }
    await waitFor(() => isPortFree(cloudPort), 15_000);
  };

  try {
    const up = await waitFor(async () => {
      // A failed push leaves the CLI watching for changes forever; bail out.
      if (/\[ERROR\]/.test(output)) return true;
      if (done || !/Convex functions ready/.test(output)) return done;
      try {
        const response = await fetch(`http://127.0.0.1:${cloudPort}/instance_name`, {
          signal: AbortSignal.timeout(2_000),
        });
        return response.ok && (await response.text()) === deploymentName;
      } catch {
        return false;
      }
    }, 120_000);
    if (done || !up || /\[ERROR\]/.test(output)) {
      throw new Error(`convex dev did not bring up ${deploymentName} on port ${cloudPort}.\n${indent(output)}`);
    }
    await task();
  } finally {
    await stop();
  }
}

// ---------------------------------------------------------------------------
// Ports

/**
 * Every worktree gets a "slot" derived from its directory name, which maps to
 * a block of ports well away from the defaults the main checkout uses
 * (apps 4000-4002, Convex 3210/3211). If any port of the slot already belongs
 * to another worktree, or is in use by some other process, the next slot is
 * tried.
 *
 * Checking only for ports in use is not enough: a worktree that is not
 * running leaves its ports free, so a second worktree would get the same
 * slot, and whichever starts `pnpm dev` second fails on the port.
 */
async function pickSlot(slug, apps, worktreeRoot, claimed) {
  const hash = createHash("sha256").update(slug).digest();
  const start = (hash.readUInt16BE(0) % MAX_SLOTS) + 1;
  // Ports this same worktree already uses count as ours (re-runs while it is up).
  const ours = apps.flatMap((app) => appPorts(path.join(worktreeRoot, "apps", app.name)));
  for (let attempt = 0; attempt < MAX_SLOTS; attempt++) {
    const slot = ((start - 1 + attempt) % MAX_SLOTS) + 1;
    const ports = apps.flatMap((app) => {
      const p = portsFor(slot, app);
      return [p.app, p.cloud, p.site];
    });
    if (ports.some((port) => claimed.has(port))) continue;
    const busy = [];
    for (const port of ports) {
      if (!(await isPortFree(port))) busy.push(port);
    }
    if (busy.every((port) => ours.includes(port))) return slot;
  }
  throw new Error(
    "Could not find a free block of ports for this worktree: every slot is used by another worktree or a running process. " +
      "Remove the worktrees you no longer need (`git worktree remove <dir>`) and run this again.",
  );
}

/**
 * Ports already given to the apps of every other worktree of this repo (and
 * the main checkout), whether or not they are running, mapped to who owns
 * them.
 */
function claimedPorts(worktreeRoot) {
  const claimed = new Map();
  for (const root of worktreeRoots()) {
    if (path.resolve(root) === path.resolve(worktreeRoot)) continue;
    const appsDir = path.join(root, "apps");
    if (!fs.existsSync(appsDir)) continue;
    for (const name of fs.readdirSync(appsDir)) {
      for (const port of appPorts(path.join(appsDir, name))) {
        if (!claimed.has(port)) claimed.set(port, `${root} (${name})`);
      }
    }
  }
  return claimed;
}

/** Every checkout of this repo: the main one first, then each worktree. */
function worktreeRoots() {
  return git(["worktree", "list", "--porcelain"])
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

function portsFor(slot, app) {
  return {
    app: app.defaultPort + 100 * slot,
    cloud: 3210 + 10 * slot + 2 * app.index,
    site: 3210 + 10 * slot + 2 * app.index + 1,
  };
}

/**
 * Ports an app of some checkout is set up to use: the dev server and the
 * Convex URLs from its `.env.local`, plus the backend ports in its local
 * deployment's config (normally the same, unless one was edited by hand).
 */
function appPorts(appDir) {
  const ports = [];
  const envPath = path.join(appDir, ".env.local");
  if (fs.existsSync(envPath)) {
    const env = parseEnv(fs.readFileSync(envPath, "utf8"));
    ports.push(Number(env.PORT), urlPort(env.VITE_CONVEX_URL), urlPort(env.VITE_CONVEX_SITE_URL));
  }
  const config = readJson(path.join(appDir, CONVEX_STATE_DIR, "config.json"));
  ports.push(Number(config?.ports?.cloud), Number(config?.ports?.site));
  return [...new Set(ports.filter((port) => Number.isInteger(port) && port > 0))];
}

/** Port of a URL such as `http://127.0.0.1:3470`, or null when unusable. */
function urlPort(url) {
  try {
    return url ? Number(new URL(url).port) || null : null;
  } catch {
    return null;
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    // "::" is dual-stack on Linux/macOS, so it also collides with 0.0.0.0 and
    // ::1 listeners (the Convex backend and Vite respectively).
    server.listen({ port, host: "::" }, () => server.close(() => resolve(true)));
  }).then((free) =>
    free
      ? new Promise((resolve) => {
          const server = net.createServer();
          server.unref();
          server.once("error", () => resolve(false));
          server.listen({ port, host: "0.0.0.0" }, () => server.close(() => resolve(true)));
        })
      : false,
  );
}

// ---------------------------------------------------------------------------
// Helpers

function parseArgs(argv) {
  const options = { apps: [], force: false, install: true, skipClerk: false, from: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--force") options.force = true;
    else if (arg === "--no-install") options.install = false;
    else if (arg === "--skip-clerk") options.skipClerk = true;
    else if (arg === "--from") options.from = path.resolve(argv[++i] ?? "");
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: pnpm worktree:setup [app ...] [--force] [--no-install] [--skip-clerk] [--from <main checkout>]");
      process.exit(0);
    } else if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}`);
    else options.apps.push(arg);
  }
  return options;
}

function resolveApps(mainRoot, worktreeRoot, requested) {
  const appsDir = path.join(worktreeRoot, "apps");
  const all = fs
    .readdirSync(appsDir)
    .filter((name) => fs.existsSync(path.join(appsDir, name, "package.json")))
    .sort();
  const names = requested.length > 0 ? requested : all.filter((name) => fs.existsSync(path.join(mainRoot, "apps", name, ".env.local")));
  return names.map((name) => {
    if (!all.includes(name)) throw new Error(`Unknown app "${name}" (have: ${all.join(", ")})`);
    if (!fs.existsSync(path.join(mainRoot, "apps", name, ".env.local"))) {
      throw new Error(`apps/${name}/.env.local does not exist in the main checkout; nothing to copy.`);
    }
    return { name, index: all.indexOf(name), defaultPort: defaultAppPort(path.join(appsDir, name)) ?? 4000 + all.indexOf(name) };
  });
}

/** Reads `defineAppConfig({ port: 4001 })` from the app's vite.config.ts. */
function defaultAppPort(appDir) {
  const file = path.join(appDir, "vite.config.ts");
  if (!fs.existsSync(file)) return null;
  const match = fs.readFileSync(file, "utf8").match(/port:\s*(\d+)/);
  return match ? Number(match[1]) : null;
}

function copyRootEnv(mainRoot, worktreeRoot, force) {
  const source = path.join(mainRoot, ".env.local");
  const target = path.join(worktreeRoot, ".env.local");
  if (fs.existsSync(source) && (force || !fs.existsSync(target))) {
    fs.copyFileSync(source, target);
    console.log("▸ root .env.local copied\n");
  }
}

function worktreeSlug(worktreeRoot) {
  return path
    .basename(worktreeRoot)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(-20);
}

/**
 * Clerk publishable keys are `pk_<env>_<base64(frontend-api-host + "$")>`,
 * which is exactly the domain Convex's auth.config.ts needs.
 */
function clerkFrontendApiUrl(publishableKey) {
  const match = publishableKey?.match(/^pk_(?:test|live)_(.+)$/);
  if (!match) return null;
  const host = Buffer.from(match[1], "base64").toString("utf8").replace(/\$$/, "");
  return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : null;
}

/** Consistent copy of a SQLite database that another process may be writing. */
async function backupSqlite(source, target) {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, target);
  } finally {
    db.close();
  }
}

function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || line.trim().startsWith("#")) continue;
    let value = match[2];
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    env[match[1]] = value;
  }
  return env;
}

/** Replaces `NAME=…` in place, or appends it, keeping everything else intact. */
function setEnvVar(text, name, value, comment = null) {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}\\s*=.*$`, "m");
  if (pattern.test(text)) return text.replace(pattern, line);
  const separator = text.length === 0 || text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${separator}${comment ? `${comment}\n` : ""}${line}\n`;
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Runs git against the repository that contains the current directory. Git
 * hooks and some tools export GIT_DIR / GIT_WORK_TREE, which would redirect
 * `rev-parse` to a different checkout and make the script copy state between
 * the wrong trees, so those overrides are dropped.
 */
function git(args) {
  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ]) {
    delete env[key];
  }
  return execFileSync("git", args, { encoding: "utf8", env }).trim();
}

/**
 * Takes the repo-wide setup lock, waiting while another run holds it, and
 * returns the function that releases it.
 *
 * The lock is a server listening on a loopback port derived from the git
 * common dir, which every checkout of the repo shares. Binding a port is
 * atomic, and the operating system frees it as soon as its process exits,
 * however it exits (Ctrl-C and kill -9 skip `finally`), so a dead run can
 * never leave a stale lock behind and there is nothing to clean up.
 */
async function acquireLock(commonDir) {
  const hash = createHash("sha256").update(commonDir).digest();
  const port = LOCK_PORTS.first + (hash.readUInt16BE(0) % LOCK_PORTS.count);
  let announced = false;
  for (;;) {
    const server = net.createServer((socket) => {
      // A waiter that gave up while this run was blocked resets the
      // connection; unhandled, that error would kill the run holding the lock.
      socket.on("error", () => {});
      socket.end(`${LOCK_GREETING} ${process.pid}\n`);
    });
    const error = await new Promise((resolve) => {
      server.once("error", resolve);
      server.listen({ port, host: "127.0.0.1" }, () => resolve(null));
    });
    if (error === null) {
      server.unref();
      return () => new Promise((resolve) => server.close(() => resolve()));
    }
    if (error.code !== "EADDRINUSE") throw error;

    const holder = await lockHolder(port);
    if (holder === "released") continue;
    if (holder === "foreign") {
      throw new Error(
        `Port ${port}, which worktree:setup listens on as its lock, is taken by another program. Stop it and run this again.`,
      );
    }
    if (!announced) {
      const who = holder === "busy" ? `whoever holds port ${port} (normally another worktree setup)` : `another worktree setup (pid ${holder.pid})`;
      console.log(`▸ waiting for ${who} to finish`);
      announced = true;
    }
    await sleep(1_000);
  }
}

/**
 * Who listens on the lock port: `{ pid }` for another run of this script,
 * "released" when nobody does any more, "foreign" as soon as a program says
 * anything that is not the lock's greeting, and "busy" when nobody answers,
 * which is what a run blocked in a synchronous call (execFileSync, cpSync)
 * looks like.
 */
function lockHolder(port) {
  return new Promise((resolve) => {
    let data = "";
    const socket = net.connect({ port, host: "127.0.0.1" });
    const settle = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(2_000, () => settle("busy"));
    socket.on("data", (chunk) => {
      data += chunk;
      const greeting = data.match(LOCK_GREETING_LINE);
      if (greeting) settle({ pid: Number(greeting[1]) });
      else if (!couldBeGreeting(data)) settle("foreign");
    });
    // Closed before a full greeting: a holder that died mid-connection when
    // what arrived (if anything) was the start of one; try again.
    socket.on("end", () => settle(couldBeGreeting(data) ? "busy" : "foreign"));
    socket.on("error", (error) => settle(error.code === "ECONNREFUSED" ? "released" : "busy"));
  });
}

/** Whether `data` is the lock's greeting so far, cut short anywhere. */
function couldBeGreeting(data) {
  const prefix = `${LOCK_GREETING} `;
  return data.length <= prefix.length ? prefix.startsWith(data) : data.startsWith(prefix) && /^\d*$/.test(data.slice(prefix.length));
}

async function waitFor(predicate, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(intervalMs);
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function indent(text) {
  return text
    .trim()
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}
