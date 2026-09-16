import { describe, expect, it } from "vitest";
import {
  APP_VERSION,
  fetchUpdateAvailable,
  parseVersion,
  VERSION_PATH,
  versionResponse,
} from "./app-update.ts";

describe("versionResponse", () => {
  it("answers with this build's version and forbids caching", async () => {
    const response = versionResponse();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ version: APP_VERSION });
  });
});

describe("parseVersion", () => {
  it("reads a well-formed body", () => {
    expect(parseVersion({ version: "abc1234" })).toBe("abc1234");
  });

  it("rejects anything else", () => {
    expect(parseVersion(null)).toBeNull();
    expect(parseVersion("abc1234")).toBeNull();
    expect(parseVersion({})).toBeNull();
    expect(parseVersion({ version: "" })).toBeNull();
    expect(parseVersion({ version: 7 })).toBeNull();
  });
});

describe("fetchUpdateAvailable", () => {
  const answering =
    (response: () => Response | Promise<Response>): typeof fetch =>
    async (input, init) => {
      expect(input).toBe(VERSION_PATH);
      expect(init?.cache).toBe("no-store");
      return response();
    };

  it("is false while the server runs the same build", async () => {
    await expect(fetchUpdateAvailable(answering(versionResponse))).resolves.toBe(
      false,
    );
  });

  it("is true once the server reports another build", async () => {
    const other = answering(() => Response.json({ version: "newer00" }));
    await expect(fetchUpdateAvailable(other)).resolves.toBe(true);
  });

  it("ignores an error page, a malformed body and a failed request", async () => {
    const errorPage = answering(
      () => new Response("<html>502</html>", { status: 502 }),
    );
    await expect(fetchUpdateAvailable(errorPage)).resolves.toBe(false);

    const html = answering(
      () =>
        new Response("<html>maintenance</html>", {
          headers: { "content-type": "text/html" },
        }),
    );
    await expect(fetchUpdateAvailable(html)).resolves.toBe(false);

    const offline = answering(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(fetchUpdateAvailable(offline)).resolves.toBe(false);
  });
});
