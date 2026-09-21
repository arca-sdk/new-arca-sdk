import { describe, expect, it, vi } from "vitest";
import {
  fetchTokenThroughOutage,
  FIRST_RETRY_MS,
  isOutageError,
  MAX_RETRY_MS,
} from "./outage-auth.ts";

const offline = () =>
  Object.assign(new Error("offline"), { code: "clerk_offline" });

describe("isOutageError", () => {
  it("recognizes an unreachable server", () => {
    expect(isOutageError(offline())).toBe(true);
    expect(isOutageError({ code: "network_error" })).toBe(true);
    expect(isOutageError(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("counts any failure while the browser reports no network", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(isOutageError(new Error("anything"))).toBe(true);
    expect(isOutageError({ code: "resource_not_found" })).toBe(true);
    vi.unstubAllGlobals();
  });

  it("leaves the server's own refusals alone", () => {
    expect(isOutageError(new Error("JWT template not found"))).toBe(false);
    expect(isOutageError({ code: "resource_not_found" })).toBe(false);
    expect(isOutageError(null)).toBe(false);
  });
});

describe("fetchTokenThroughOutage", () => {
  it("repeats the request until the server answers, backing off", async () => {
    const waits: number[] = [];
    let calls = 0;
    const token = await fetchTokenThroughOutage(
      async () => {
        calls += 1;
        if (calls <= 6) throw offline();
        return "token";
      },
      {
        isSignedIn: () => true,
        wait: async (ms) => void waits.push(ms),
      },
    );
    expect(token).toBe("token");
    expect(waits[0]).toBe(FIRST_RETRY_MS);
    expect(waits[1]).toBe(FIRST_RETRY_MS * 2);
    expect(Math.max(...waits)).toBe(MAX_RETRY_MS);
  });

  it("gives up once the user is signed out", async () => {
    let signedIn = true;
    const token = await fetchTokenThroughOutage(
      async () => {
        throw offline();
      },
      {
        isSignedIn: () => signedIn,
        wait: async () => {
          signedIn = false;
        },
      },
    );
    expect(token).toBeNull();
  });

  it("does not repeat what the server refused or answered with null", async () => {
    let calls = 0;
    await expect(
      fetchTokenThroughOutage(
        async () => {
          calls += 1;
          throw new Error("JWT template not found");
        },
        { isSignedIn: () => true, wait: async () => {} },
      ),
    ).rejects.toThrow("JWT template not found");
    expect(calls).toBe(1);
    expect(
      await fetchTokenThroughOutage(async () => null, {
        isSignedIn: () => true,
        wait: async () => {},
      }),
    ).toBeNull();
  });
});
