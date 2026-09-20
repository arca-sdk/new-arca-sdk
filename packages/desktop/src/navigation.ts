/** What the shell does with a navigation the page asked for. */
export type NavigationDecision = "allow" | "external" | "deny";

/** Pages where Clerk may send the window to another site and back (OAuth, SAML). */
const AUTH_PATHS = ["/sign-in", "/sign-up"];

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Whether `url` is a page of the app the shell was built for. */
export function isAppUrl(appOrigin: string, url: string): boolean {
  return parse(url)?.origin === appOrigin;
}

/** Whether `url` is one of the app's sign-in or sign-up pages. */
export function isAuthUrl(appOrigin: string, url: string): boolean {
  const parsed = parse(url);
  if (parsed?.origin !== appOrigin) return false;
  return AUTH_PATHS.some(
    (path) => parsed.pathname === path || parsed.pathname.startsWith(`${path}/`),
  );
}

/** Whether `host` is `domain` or one of its subdomains. */
function isHostWithin(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Whether the shell may be pointed at `url` at all: HTTPS, or plain HTTP for
 * a dev server on this machine. Anything else (`data:`, `file:`, a LAN host
 * over HTTP) would put a page nobody vouches for behind the printer bridge.
 */
export function isLoadableAppUrl(url: string): boolean {
  const parsed = parse(url);
  if (!parsed) return false;
  if (parsed.protocol === "https:") return true;
  return (
    parsed.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
  );
}

/**
 * Where a top-level navigation or redirect goes. The window is the app and
 * nothing else: it stays on the app's origin, plus the hosts the session
 * needs (`authHosts`, subdomains included). Those are reachable from any
 * page and not only from the sign-in form, because Clerk bounces through its
 * own domain whenever it has to refresh the session (its "handshake"). Any
 * other link, the "terms" under the sign-in form included, opens in the
 * system browser instead of stranding the cashier on a page with no way
 * back; whatever is not a web page (`file:`, `javascript:`, a custom
 * protocol) goes nowhere.
 */
export function decideNavigation(input: {
  appOrigin: string;
  authHosts: readonly string[];
  targetUrl: string;
}): NavigationDecision {
  const target = parse(input.targetUrl);
  if (!target) return "deny";
  if (target.origin === input.appOrigin) return "allow";
  if (target.protocol !== "https:") return "deny";
  return input.authHosts.some((domain) => isHostWithin(target.hostname, domain))
    ? "allow"
    : "external";
}

/**
 * The user agent without the tokens that give the shell away. Identity
 * providers (Google first among them) refuse to sign in from an embedded
 * browser, and what is left is the user agent of the Chrome this Electron
 * was built from.
 */
export function browserUserAgent(userAgent: string, appName: string): string {
  const escaped = appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return userAgent
    .replace(/\sElectron\/\S+/, "")
    .replace(new RegExp(`\\s${escaped}\\/\\S+`), "");
}
