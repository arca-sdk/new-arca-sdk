import path from "node:path";
import { app } from "electron";
import { startDesktopApp } from "@arca-sdk/desktop";

/** Replaced by scripts/build.mjs with the values of the build. */
declare const __POS_URL__: string;
declare const __UPDATE_URL__: string;

/**
 * The deployed POS this build opens. A checkout run with `pnpm start` may
 * point somewhere else (the local dev server, a preview deploy) through
 * `POS_URL`; an installed app always opens the URL it was built with, so
 * nothing on the machine can swap the page behind the cashier's session.
 */
const appUrl = (!app.isPackaged && process.env.POS_URL) || __POS_URL__;

startDesktopApp({
  appUrl,
  // Clerk (production on sur.uno, development on clerk.accounts.dev) and
  // Google, the identity provider enabled on it. Google finishes a sign-in
  // with a hop through accounts.youtube.com to set its own cookies.
  authHosts: [
    "sur.uno",
    "clerk.accounts.dev",
    "accounts.google.com",
    "accounts.youtube.com",
  ],
  title: "POS ARCA",
  updateUrl: __UPDATE_URL__ || undefined,
  preloadPath: path.join(__dirname, "preload.cjs"),
  closeWarning: "Si hay una venta sin cobrar en pantalla, se pierde.",
});
