import { describe, expect, it, vi } from "vitest";
import { isNetworkError, requestErrorMessage, withTimeout } from "./connection.ts";

describe("withTimeout", () => {
  it("passes a value that arrives in time through", async () => {
    await expect(withTimeout(Promise.resolve(42), 50, "late")).resolves.toBe(42);
  });

  it("passes a rejection through unchanged", async () => {
    const failure = new Error("boom");
    await expect(withTimeout(Promise.reject(failure), 50, "late")).rejects.toBe(
      failure,
    );
  });

  it("rejects with the message once the deadline passes", async () => {
    vi.useFakeTimers();
    try {
      // Never settles, like a Convex query queued behind a dead socket.
      const pending = withTimeout(new Promise<never>(() => {}), 1000, "late");
      const outcome = expect(pending).rejects.toThrow("late");
      vi.advanceTimersByTime(1000);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isNetworkError", () => {
  it("recognises the fetch failures of the major engines", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(
      isNetworkError(new TypeError("NetworkError when attempting to fetch resource.")),
    ).toBe(true);
  });

  it("leaves server-side errors alone", () => {
    expect(isNetworkError(new Error("Failed to fetch"))).toBe(false);
    expect(isNetworkError(new TypeError("x is not a function"))).toBe(false);
    expect(isNetworkError("Failed to fetch")).toBe(false);
  });
});

describe("requestErrorMessage", () => {
  it("replaces a network failure with the no-connection line", () => {
    expect(requestErrorMessage(new TypeError("Failed to fetch"))).toMatch(
      /^Sin conexión/,
    );
  });

  it("keeps the server's message for anything else", () => {
    expect(requestErrorMessage(new Error("CUIT inválido"))).toBe("CUIT inválido");
    expect(requestErrorMessage("raro")).toBe("raro");
  });
});
