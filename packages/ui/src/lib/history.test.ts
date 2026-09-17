import { describe, expect, it } from "vitest";
import {
  amendHistory,
  createHistory,
  HISTORY_LIMIT,
  pushHistory,
  redoHistory,
  undoHistory,
} from "./history.ts";

describe("pushHistory", () => {
  it("moves the present into the past and drops the future", () => {
    const history = { past: [0], present: 1, future: [9] };
    expect(pushHistory(history, 2)).toEqual({
      past: [0, 1],
      present: 2,
      future: [],
    });
  });

  it("ignores setting the same value again", () => {
    const history = createHistory("a");
    expect(pushHistory(history, "a")).toBe(history);
  });

  it("keeps at most HISTORY_LIMIT steps", () => {
    let history = createHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 5; i++) {
      history = pushHistory(history, i);
    }
    expect(history.past).toHaveLength(HISTORY_LIMIT);
    expect(history.past[0]).toBe(5);
    expect(history.present).toBe(HISTORY_LIMIT + 5);
  });
});

describe("undoHistory / redoHistory", () => {
  it("walks back one step at a time and forward again", () => {
    let history = createHistory<number[]>([]);
    history = pushHistory(history, [1]);
    history = pushHistory(history, [1, 2]);
    history = pushHistory(history, [1, 2, 3]);

    history = undoHistory(history);
    expect(history.present).toEqual([1, 2]);
    history = undoHistory(history);
    expect(history.present).toEqual([1]);

    history = redoHistory(history);
    expect(history.present).toEqual([1, 2]);
    history = redoHistory(history);
    expect(history.present).toEqual([1, 2, 3]);
  });

  it("is a no-op at either end", () => {
    const history = createHistory("only");
    expect(undoHistory(history)).toBe(history);
    expect(redoHistory(history)).toBe(history);
  });

  it("a new edit after an undo discards what could be redone", () => {
    let history = createHistory(0);
    history = pushHistory(history, 1);
    history = pushHistory(history, 2);
    history = undoHistory(history);
    history = pushHistory(history, 3);
    expect(history).toEqual({ past: [0, 1], present: 3, future: [] });
    expect(redoHistory(history)).toBe(history);
  });
});

describe("amendHistory", () => {
  it("rewrites present, past and future without adding a step", () => {
    const history = { past: [1, 2], present: 3, future: [5, 4] };
    expect(amendHistory(history, (n) => n * 10)).toEqual({
      past: [10, 20],
      present: 30,
      future: [50, 40],
    });
  });

  it("returns the same history when every state comes back unchanged", () => {
    const a = { n: 1 };
    const history = { past: [a], present: a, future: [] };
    expect(amendHistory(history, (state) => state)).toBe(history);
    expect(amendHistory(history, () => ({ n: 1 }))).not.toBe(history);
  });
});
