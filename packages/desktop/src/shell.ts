import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  net,
  screen,
  session,
  shell,
} from "electron";
import { readJsonFile, writeJsonFile } from "./json-file.ts";
import {
  browserUserAgent,
  decideNavigation,
  isAppUrl,
  isAuthUrl,
  isLoadableAppUrl,
} from "./navigation.ts";
import { offlinePageUrl } from "./offline-page.ts";
import { setUpAutoUpdate } from "./auto-update.ts";
import { setUpPrinterDevices } from "./printer-devices.ts";
import { setUpPrinterBridge } from "./tcp-print.ts";
import {
  clampZoomLevel,
  isOnSomeDisplay,
  parseWindowState,
  type WindowState,
} from "./window-state.ts";

export interface DesktopAppConfig {
  /** The deployed web app the window shows, e.g. `https://pos.sur.uno`. */
  appUrl: string;
  /**
   * Hosts (subdomains included) a sign-in may visit inside the window: the
   * Clerk instance and the identity providers enabled on it. Every other
   * external link opens in the system browser.
   */
  authHosts: readonly string[];
  /** Window title until the page sets its own, and the name in dialogs. */
  title: string;
  /**
   * Where packaged builds look for a newer shell (an electron-updater
   * "generic" feed). Without it the shell never updates itself; the web app
   * inside it still does, on every deploy.
   */
  updateUrl?: string;
  /** What closing the window puts at risk, for the confirmation. */
  closeWarning: string;
  /**
   * Absolute path of the bundled `@arca-sdk/desktop/preload`, which gives the
   * page `window.arcaDesktop` (printing to a network printer). Without it the
   * app is limited to what a browser can do.
   */
  preloadPath?: string;
}

/** Served by every app (see `VERSION_PATH` in `@arca-sdk/ui`); cheap to ask. */
const PROBE_PATH = "/version";
const RETRY_MS = 5_000;
/** Chromium's code for a load the page itself cancelled; not a failure. */
const ERR_ABORTED = -3;

/** Permissions the page may get without asking; everything else is refused. */
const GRANTED_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write"]);
/**
 * What the page may additionally *have*: the device APIs, whose request side
 * is the chooser of printer-devices.ts rather than a permission prompt.
 */
const CHECKED_PERMISSIONS = new Set([...GRANTED_PERMISSIONS, "usb", "serial"]);

/**
 * Runs the desktop version of an app: one window showing the deployed web
 * app, with what a browser gave it for free (device chooser, fullscreen,
 * zoom, a remembered session) and without what a register must not have
 * (reload and close shortcuts, a menu bar stealing Alt, stray navigation).
 */
export function startDesktopApp(config: DesktopAppConfig): void {
  if (!isLoadableAppUrl(config.appUrl)) {
    throw new Error(
      `${config.appUrl} is not an HTTPS URL (or an HTTP one on localhost).`,
    );
  }
  const appOrigin = new URL(config.appUrl).origin;
  let window: BrowserWindow | null = null;
  let forgetPrinter: () => Promise<void> = async () => {};

  // An installed app is not to be driven from outside: whoever can pass it a
  // debugging port can read the cashier's session.
  if (app.isPackaged) {
    app.commandLine.removeSwitch("remote-debugging-port");
    app.commandLine.removeSwitch("remote-debugging-pipe");
  }

  // A second instance would fight the first one for the USB printer.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  const stateFile = () => path.join(app.getPath("userData"), "window-state.json");

  function createWindow() {
    const state = parseWindowState(readJsonFile(stateFile()));
    const displays = screen.getAllDisplays().map((display) => display.workArea);
    const bounds =
      state.bounds && isOnSomeDisplay(state.bounds, displays) ? state.bounds : null;

    const created = new BrowserWindow({
      ...(bounds ?? { width: 1280, height: 800 }),
      minWidth: 800,
      minHeight: 600,
      show: false,
      title: config.title,
      autoHideMenuBar: true,
      webPreferences: {
        // The page is remote content: it stays in the browser sandbox, and
        // the only way into this process is the bridge of src/bridge.ts.
        preload: config.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
      },
    });
    window = created;
    let zoomLevel = state.zoomLevel;
    let showingOffline = false;
    let retryTimer: NodeJS.Timeout | null = null;

    if (state.maximized) created.maximize();
    if (state.fullScreen) created.setFullScreen(true);
    created.once("ready-to-show", () => created.show());

    const contents = created.webContents;

    function saveState() {
      const next: WindowState = {
        bounds: created.getNormalBounds(),
        maximized: created.isMaximized(),
        fullScreen: created.isFullScreen(),
        zoomLevel,
      };
      writeJsonFile(stateFile(), next);
    }

    function setZoom(level: number) {
      zoomLevel = clampZoomLevel(level);
      contents.setZoomLevel(zoomLevel);
    }

    function stopRetrying() {
      if (retryTimer) clearInterval(retryTimer);
      retryTimer = null;
    }

    function loadApp() {
      stopRetrying();
      showingOffline = false;
      void contents.loadURL(config.appUrl).catch(() => {
        // did-fail-load shows the offline page.
      });
    }

    /** Shows the offline page and comes back as soon as the app answers. */
    function showOffline() {
      showingOffline = true;
      void contents
        .loadURL(offlinePageUrl({ appUrl: config.appUrl, title: config.title }))
        .catch(() => {});
      retryTimer ??= setInterval(() => {
        net
          .fetch(new URL(PROBE_PATH, config.appUrl).href, { cache: "no-store" })
          .then((response) => {
            if (response.ok && showingOffline) loadApp();
          })
          .catch(() => {});
      }, RETRY_MS);
    }

    contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      if (isAppUrl(appOrigin, url)) showOffline();
    });
    contents.on("did-navigate", (_event, url, httpResponseCode) => {
      if (isAppUrl(appOrigin, url)) {
        // A deploy in progress or a server error: better than a bare 5xx.
        if (httpResponseCode >= 500) showOffline();
        else {
          showingOffline = false;
          stopRetrying();
        }
      }
    });
    contents.on("did-finish-load", () => contents.setZoomLevel(zoomLevel));

    contents.on("render-process-gone", (_event, details) => {
      if (details.reason === "clean-exit") return;
      loadApp();
    });

    // Redirects go through the same policy as links: a sign-in is mostly
    // 302s, and an unchecked one could land the window anywhere.
    const guardNavigation = (
      event: { preventDefault: () => void },
      targetUrl: string,
      isMainFrame = true,
    ) => {
      if (!isMainFrame) return;
      const decision = decideNavigation({
        appOrigin,
        authHosts: config.authHosts,
        targetUrl,
      });
      if (decision === "allow") return;
      event.preventDefault();
      // Named in the log so a provider hop missing from `authHosts` can be
      // told apart from a sign-in that is simply broken.
      console.warn(`navigation ${decision}: ${new URL(targetUrl).origin}`);
      if (decision === "external") void shell.openExternal(targetUrl);
    };
    contents.on("will-navigate", (event, targetUrl) =>
      guardNavigation(event, targetUrl),
    );
    contents.on("will-redirect", (event, targetUrl, _isInPlace, isMainFrame) =>
      guardNavigation(event, targetUrl, isMainFrame),
    );
    contents.setWindowOpenHandler(({ url }) => {
      if (URL.canParse(url) && new URL(url).protocol === "https:") {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    // The shortcuts a browser had and the register still wants. Everything
    // else a browser binds (reload, close, print, devtools, back) is gone
    // with the menu, which leaves those keys to the app's own hotkeys.
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isAutoRepeat) return;
      const mod = input.control || input.meta;
      const key = input.key;
      if (key === "F11" && !mod && !input.alt && !input.shift) {
        created.setFullScreen(!created.isFullScreen());
      } else if (mod && !input.alt && (key === "+" || key === "=")) {
        setZoom(zoomLevel + 0.5);
      } else if (mod && !input.alt && key === "-") {
        setZoom(zoomLevel - 0.5);
      } else if (mod && !input.alt && !input.shift && key === "0") {
        setZoom(0);
      } else if (mod && input.shift && !input.alt && key.toLowerCase() === "u") {
        void forgetPrinter();
      } else if (
        !app.isPackaged &&
        mod &&
        input.shift &&
        key.toLowerCase() === "i"
      ) {
        contents.toggleDevTools();
      } else {
        return;
      }
      event.preventDefault();
    });

    let closing = false;
    // Windows logging off or shutting down: a question nobody is there to
    // answer would hold the whole session open.
    created.on("query-session-end", () => {
      closing = true;
    });
    created.on("close", (event) => {
      saveState();
      if (closing) return;
      const url = contents.getURL();
      // Nothing to lose on the offline page or before signing in.
      if (!isAppUrl(appOrigin, url) || isAuthUrl(appOrigin, url)) return;
      const response = dialog.showMessageBoxSync(created, {
        type: "question",
        message: `¿Cerrar ${config.title}?`,
        detail: config.closeWarning,
        buttons: ["Cerrar", "Cancelar"],
        cancelId: 1,
        defaultId: 1,
      });
      if (response === 0) closing = true;
      else event.preventDefault();
    });
    created.on("closed", () => {
      stopRetrying();
      if (window === created) window = null;
    });

    loadApp();
  }

  void app.whenReady().then(() => {
    // macOS needs a menu for Cmd+Q and for copy and paste to work at all;
    // elsewhere there is none, so Alt reaches the app's Ctrl+Alt+Enter.
    Menu.setApplicationMenu(
      process.platform === "darwin"
        ? Menu.buildFromTemplate([
            { role: "appMenu" },
            { role: "editMenu" },
            { role: "windowMenu" },
          ])
        : null,
    );

    const defaultSession = session.defaultSession;
    defaultSession.setUserAgent(
      browserUserAgent(defaultSession.getUserAgent(), app.getName()),
    );
    // Decided on the frame that asks, not on what the window shows: only the
    // app's own top frame gets anything, never a frame embedded in it.
    defaultSession.setPermissionRequestHandler(
      (_contents, permission, callback, details) => {
        callback(
          details.isMainFrame &&
            isAppUrl(appOrigin, details.requestingUrl) &&
            GRANTED_PERMISSIONS.has(permission),
        );
      },
    );
    defaultSession.setPermissionCheckHandler(
      (_contents, permission, requestingOrigin, details) =>
        details.isMainFrame !== false &&
        isAppUrl(appOrigin, requestingOrigin) &&
        CHECKED_PERMISSIONS.has(permission),
    );
    const printers = setUpPrinterDevices({
      session: defaultSession,
      appOrigin,
      getWindow: () => window,
    });
    forgetPrinter = printers.forgetPrinter;
    if (config.preloadPath) {
      setUpPrinterBridge({
        appOrigin,
        approveLanPrinter: printers.approveLanPrinter,
        lanPrinter: printers.lanPrinter,
        rememberLanPrinter: printers.rememberLanPrinter,
        forgetPrinters: printers.forgetAll,
      });
    }

    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });

    if (config.updateUrl) setUpAutoUpdate(config.updateUrl);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  // No window but the one created here, whatever the page tries.
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}
