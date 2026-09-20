import { app } from "electron";
import electronUpdater from "electron-updater";

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * Keeps the shell itself (Electron, and with it Chromium) up to date. A new
 * version downloads in the background and installs when the app is next
 * closed: the shell never restarts on its own, for the same reason the web
 * app never reloads on its own — there may be a sale half rung up.
 *
 * Only packaged builds update, and a failed check is left for the next one.
 */
export function setUpAutoUpdate(updateUrl: string): void {
  if (!app.isPackaged) return;
  // An installer downloaded over plain HTTP is an installer anyone on the
  // path can replace.
  if (!URL.canParse(updateUrl) || new URL(updateUrl).protocol !== "https:") {
    console.error(`auto-update: ${updateUrl} is not an HTTPS URL; updates are off.`);
    return;
  }
  const { autoUpdater } = electronUpdater;
  autoUpdater.setFeedURL({ provider: "generic", url: updateUrl });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", (error) => {
    console.error("auto-update:", error.message);
  });
  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, CHECK_EVERY_MS);
}
