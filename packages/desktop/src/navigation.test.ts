import { describe, expect, it } from "vitest";
import {
  browserUserAgent,
  decideNavigation,
  isAuthUrl,
} from "./navigation.ts";

const appOrigin = "https://pos.sur.uno";

describe("decideNavigation", () => {
  it("stays inside the app", () => {
    expect(
      decideNavigation({
        appOrigin,
        currentUrl: "https://pos.sur.uno/",
        targetUrl: "https://pos.sur.uno/catalog",
      }),
    ).toBe("allow");
  });

  it("comes back to the app from the offline page", () => {
    expect(
      decideNavigation({
        appOrigin,
        currentUrl: "data:text/html,offline",
        targetUrl: "https://pos.sur.uno/",
      }),
    ).toBe("allow");
  });

  it("sends a link to another site to the system browser", () => {
    expect(
      decideNavigation({
        appOrigin,
        currentUrl: "https://pos.sur.uno/history",
        targetUrl: "https://www.arca.gob.ar/fe/qr/?p=abc",
      }),
    ).toBe("external");
  });

  it("lets a sign-in leave for the identity provider and hop between sites", () => {
    expect(
      decideNavigation({
        appOrigin,
        currentUrl: "https://pos.sur.uno/sign-in/factor-one",
        targetUrl: "https://accounts.google.com/o/oauth2/auth",
      }),
    ).toBe("allow");
    expect(
      decideNavigation({
        appOrigin,
        currentUrl: "https://accounts.google.com/o/oauth2/auth",
        targetUrl: "https://clerk.sur.uno/v1/oauth_callback",
      }),
    ).toBe("allow");
  });

  it("refuses what is not a web page", () => {
    for (const targetUrl of ["file:///etc/passwd", "javascript:alert(1)", "nope"]) {
      expect(
        decideNavigation({
          appOrigin,
          currentUrl: "https://pos.sur.uno/sign-in",
          targetUrl,
        }),
      ).toBe("deny");
    }
  });

  it("does not take a look-alike origin for the app", () => {
    expect(
      decideNavigation({
        appOrigin,
        currentUrl: "https://pos.sur.uno/",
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
