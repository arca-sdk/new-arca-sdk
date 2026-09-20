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
  title: "POS ARCA",
  updateUrl: __UPDATE_URL__ || undefined,
  preloadPath: path.join(__dirname, "preload.cjs"),
  closeWarning: "Si hay una venta sin cobrar en pantalla, se pierde.",
});
