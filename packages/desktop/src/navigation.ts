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

/**
 * Where a top-level navigation goes. The window is the app and nothing else:
 * it stays on the app's origin, except for the round trip of a sign-in with
 * an identity provider, which starts on an auth page and comes back to one.
 * Any other link opens in the system browser, and whatever is not a web page
 * (`file:`, `javascript:`, a custom protocol) goes nowhere.
 */
export function decideNavigation(input: {
  appOrigin: string;
  currentUrl: string;
  targetUrl: string;
}): NavigationDecision {
  const target = parse(input.targetUrl);
  if (!target) return "deny";
  if (target.origin === input.appOrigin) return "allow";
  if (target.protocol !== "https:") return "deny";

  const current = parse(input.currentUrl);
  const midSignIn =
    current !== null &&
    current.protocol === "https:" &&
    current.origin !== input.appOrigin;
  if (midSignIn || isAuthUrl(input.appOrigin, input.currentUrl)) return "allow";
  return "external";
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
