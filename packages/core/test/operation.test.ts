import { describe, expect, it, vi } from "vitest";
import {
  withOperationClaim,
  type OperationClaim,
  type OperationStore,
} from "../src/operation";

function store(
  claim: OperationClaim<string>,
  overrides: Partial<OperationStore<string, string>> = {},
) {
  const s: OperationStore<string, string> = {
    claim: vi.fn(async () => claim),
    release: vi.fn(async () => {}),
    replay: (recorded) => `replayed:${recorded}`,
    pendingMessage: "ya en curso",
    ...overrides,
  };
  return s;
}

describe("withOperationClaim", () => {
  it("runs the work under a fresh claim and keeps it on success", async () => {
    const s = store({ state: "claimed" });
    const run = vi.fn(async () => "done");
    await expect(withOperationClaim(s, run)).resolves.toBe("done");
    expect(run).toHaveBeenCalledOnce();
    expect(s.release).not.toHaveBeenCalled();
  });

  it("replays the recorded result without running the work again", async () => {
    const s = store({ state: "recorded", recorded: "row-1" });
    const run = vi.fn(async () => "done");
    await expect(withOperationClaim(s, run)).resolves.toBe("replayed:row-1");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an id that is still pending", async () => {
    const s = store({ state: "pending" });
    const run = vi.fn(async () => "done");
    await expect(withOperationClaim(s, run)).rejects.toThrow("ya en curso");
    expect(run).not.toHaveBeenCalled();
    expect(s.release).not.toHaveBeenCalled();
  });

  it("releases the claim when the work fails before authorization", async () => {
    const s = store({ state: "claimed" });
    await expect(
      withOperationClaim(s, async () => {
        throw new Error("WSFE caído");
      }),
    ).rejects.toThrow("WSFE caído");
    expect(s.release).toHaveBeenCalledOnce();
  });

  it("keeps the claim when the work fails after authorization", async () => {
    const s = store({ state: "claimed" });
    await expect(
      withOperationClaim(s, async (markAuthorized) => {
        markAuthorized();
        throw new Error("no se pudo guardar");
      }),
    ).rejects.toThrow("no se pudo guardar");
    expect(s.release).not.toHaveBeenCalled();
  });

  it("still throws the original error when the release itself fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = store(
      { state: "claimed" },
      {
        release: vi.fn(async () => {
          throw new Error("sin red");
        }),
      },
    );
    await expect(
      withOperationClaim(s, async () => {
        throw new Error("original");
      }),
    ).rejects.toThrow("original");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
