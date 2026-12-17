import { describe, expect, it, vi } from "vitest";
import {
  UnconfirmedRequestError,
  createRequestGate,
  isConnectionError,
  isNetworkError,
  requestErrorMessage,
  withTimeout,
} from "./connection.ts";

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

  it("does the same for a request given up on", () => {
    expect(requestErrorMessage(new UnconfirmedRequestError())).toMatch(
      /^Sin conexión/,
    );
  });

  it("promises nothing about a cart that is stored nowhere", () => {
    expect(requestErrorMessage(new TypeError("Failed to fetch"))).not.toMatch(
      /queda armado/,
    );
  });

  it("keeps the server's message for anything else", () => {
    expect(requestErrorMessage(new Error("CUIT inválido"))).toBe("CUIT inválido");
    expect(requestErrorMessage("raro")).toBe("raro");
  });
});

describe("isConnectionError", () => {
  it("covers a failed fetch and a request given up on, nothing else", () => {
    expect(isConnectionError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isConnectionError(new UnconfirmedRequestError())).toBe(true);
    expect(isConnectionError(new Error("CUIT inválido"))).toBe(false);
  });
});

describe("createRequestGate", () => {
  it("settles with the request when it lands in time", async () => {
    const gate = createRequestGate();
    await expect(gate.send(() => Promise.resolve(42), 50)).resolves.toBe(42);
    const failure = new Error("CUIT inválido");
    await expect(gate.send(() => Promise.reject(failure), 50)).rejects.toBe(
      failure,
    );
  });

  it("gives up on a request that outlives its deadline", async () => {
    vi.useFakeTimers();
    try {
      const gate = createRequestGate();
      const pending = gate.send(() => new Promise<never>(() => {}), 1000);
      const assertion = expect(pending).rejects.toBeInstanceOf(
        UnconfirmedRequestError,
      );
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on every request in flight when the link is cut", async () => {
    const gate = createRequestGate();
    const first = gate.send(() => new Promise<never>(() => {}), 60_000);
    const second = gate.send(() => new Promise<never>(() => {}), 60_000);
    gate.cut();
    await expect(first).rejects.toBeInstanceOf(UnconfirmedRequestError);
    await expect(second).rejects.toBeInstanceOf(UnconfirmedRequestError);
  });

  it("honors a cut that happens before start throws", async () => {
    const gate = createRequestGate();
    const result = gate.send(() => {
      gate.cut();
      throw new Error("start failed");
    }, 1000);
    await expect(result).rejects.toBeInstanceOf(UnconfirmedRequestError);
  });

  it("forgets a request whose start throws before returning a promise", async () => {
    vi.useFakeTimers();
    try {
      const gate = createRequestGate();
      const failure = new Error("boom");
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      try {
        await expect(
          gate.send(() => {
            throw failure;
          }, 1000),
        ).rejects.toBe(failure);
        // Neither the deadline nor a later cut has anything left to reject.
        await vi.advanceTimersByTimeAsync(1000);
        gate.cut();
        await vi.advanceTimersByTimeAsync(0);
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a request sent after a cut alone", async () => {
    const gate = createRequestGate();
    gate.cut();
    await expect(gate.send(() => Promise.resolve("ok"), 50)).resolves.toBe("ok");
  });
});
