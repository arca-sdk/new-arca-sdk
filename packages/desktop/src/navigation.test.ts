import { describe, expect, it } from "vitest";
import {
  browserUserAgent,
  decideNavigation,
  isAuthUrl,
  isLoadableAppUrl,
} from "./navigation.ts";

const appOrigin = "https://pos.sur.uno";
const authHosts = ["accounts.google.com", "clerk.pos.sur.uno"];

describe("decideNavigation", () => {
  it("stays inside the app", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://pos.sur.uno/catalog",
      }),
    ).toBe("allow");
  });

  it("comes back to the app from the offline page", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://pos.sur.uno/",
      }),
    ).toBe("allow");
  });

  it("sends a link to another site to the system browser", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://www.arca.gob.ar/fe/qr/?p=abc",
      }),
    ).toBe("external");
  });

  it("lets a sign-in leave for the identity provider and hop between sites", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://accounts.google.com/o/oauth2/auth",
      }),
    ).toBe("allow");
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://clerk.pos.sur.uno/v1/oauth_callback",
      }),
    ).toBe("allow");
  });

  it("keeps the sign-in page's other links out of the window", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://clerk.com/legal/terms",
      }),
    ).toBe("external");
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://evil.example/phish",
      }),
    ).toBe("external");
  });

  it("lets Clerk refresh the session from any page (its handshake)", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://clerk.pos.sur.uno/v1/client/handshake",
      }),
    ).toBe("allow");
  });

  it("keeps another app's Clerk out of the window", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://clerk.lossabios.sur.uno/v1/client/handshake",
      }),
    ).toBe("external");
  });

  it("matches auth hosts by subdomain, not by suffix", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://evilaccounts.google.com.evil.example/",
      }),
    ).toBe("external");
  });

  it("refuses what is not a web page", () => {
    for (const targetUrl of ["file:///etc/passwd", "javascript:alert(1)", "nope"]) {
      expect(
        decideNavigation({
          appOrigin,
          authHosts,
          targetUrl,
        }),
      ).toBe("deny");
    }
  });

  it("does not take a look-alike origin for the app", () => {
    expect(
      decideNavigation({
        appOrigin,
        authHosts,
        targetUrl: "https://pos.sur.uno.evil.example/",
      }),
    ).toBe("external");
  });
});

describe("isAuthUrl", () => {
  it("matches the auth pages and their sub-steps only", () => {
    expect(isAuthUrl(appOrigin, "https://pos.sur.uno/sign-in")).toBe(true);
    expect(isAuthUrl(appOrigin, "https://pos.sur.uno/sign-up/verify")).toBe(true);
    expect(isAuthUrl(appOrigin, "https://pos.sur.uno/sign-installed")).toBe(false);
    expect(isAuthUrl(appOrigin, "https://evil.example/sign-in")).toBe(false);
  });
});

describe("browserUserAgent", () => {
  it("drops the Electron and app tokens and keeps Chrome's", () => {
    expect(
      browserUserAgent(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) pos-desktop/0.1.0 Chrome/150.0.0.0 Electron/44.4.3 Safari/537.36",
        "pos-desktop",
      ),
    ).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
    );
  });
});

describe("isLoadableAppUrl", () => {
  it("takes HTTPS, and HTTP only from this machine", () => {
    for (const url of ["https://pos.sur.uno", "http://localhost:4001", "http://127.0.0.1:4001"]) {
      expect(isLoadableAppUrl(url), url).toBe(true);
    }
    for (const url of [
      "http://pos.sur.uno",
      "http://192.168.0.10:4001",
      "data:text/html,hi",
      "file:///tmp/x.html",
      "javascript:alert(1)",
      "nope",
    ]) {
      expect(isLoadableAppUrl(url), url).toBe(false);
    }
  });
});
