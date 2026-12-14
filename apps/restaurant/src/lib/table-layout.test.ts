import { describe, expect, it } from "vitest";
import { anchorAt, arrange, dropCell, resize, toSlots } from "./table-layout";
import { cellsOf, coordinates, firstEmpty, gridIndex, occupancy } from "./table-grid";

const table = (number: number, position: number, columns = 1, rows = 1) => ({
  number,
  position,
  columns,
  rows,
});

describe("fixed five-column grid", () => {
  it("preserves the physical rows of existing four-column layouts", () => {
    expect([0, 3, 4, 7, 8, 11].map(gridIndex)).toEqual([0, 3, 5, 8, 10, 13]);
    const previous = [table(1, gridIndex(2), 2, 2), table(2, gridIndex(4), 2)];
    expect([...occupancy(previous)!.keys()]).toEqual([2, 3, 7, 8, 5, 6]);
    expect(coordinates(9)).toEqual({ row: 1, column: 4 });
    expect(gridIndex(coordinates(9))).toBe(9);
  });

  it("swaps only the two endpoints without mutating the undo snapshot", () => {
    const layout = [table(8, 0), table(9, 1), table(11, 3), table(27, 4)];
    const swapped = arrange(layout, table(8, 4))!;
    expect(toSlots(swapped)).toEqual([27, 9, null, 11, 8]);
    expect(arrange(swapped, table(8, 0))).toEqual(layout);
    expect(toSlots(layout)).toEqual([8, 9, null, 11, 27]);
  });

  it("preserves aisles and reserves every covered cell", () => {
    const big = table(8, 0, 4, 2);
    expect(cellsOf(big)).toEqual([0, 1, 2, 3, 5, 6, 7, 8]);
    expect(firstEmpty(occupancy([big, table(9, 4)])!)).toBe(9);
    const moved = arrange([big, table(9, 4)], table(9, 9))!;
    expect(toSlots(moved)).toEqual([
      { number: 8, columns: 4, rows: 2 },
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      9,
    ]);
  });

  it("resizes from any edge while preserving the opposite edge", () => {
    const middle = table(8, 6, 2, 2);
    expect(resize(middle, "top", -1)).toEqual(table(8, 1, 2, 3));
    expect(resize(middle, "left", -1)).toEqual(table(8, 5, 3, 2));
    expect(resize(middle, "bottom", 1)).toEqual(table(8, 6, 2, 3));
    expect(resize(middle, "right", 1)).toEqual(table(8, 6, 3, 2));
    expect(resize(middle, "left", 10)).toEqual(table(8, 7, 1, 2));
    expect(resize(middle, "top", 10)).toEqual(table(8, 11, 2, 1));
    expect(resize(middle, "right", 10)).toEqual(table(8, 6, 4, 2));
    expect(resize(middle, "bottom", -10)).toEqual(table(8, 6, 2, 1));
  });

  it("allows partial self-overlap but only swaps when both new rectangles fit", () => {
    const big = table(8, 0, 2, 2);
    const small = table(9, 7);
    expect(arrange([big], table(8, 1, 2, 2))).toEqual([table(8, 1, 2, 2)]);
    expect(arrange([big, small], table(8, 0, 3, 2))).toBeNull();
    expect(arrange([big, small], table(8, 2, 2, 2))).toEqual([
      table(8, 2, 2, 2),
      table(9, 0),
    ]);
    expect(arrange([big, small, table(10, 3)], table(8, 2, 2, 2))).toBeNull();
    expect(arrange([big, table(9, 4)], table(9, 0))).toBeNull();
    expect(arrange([big, table(9, 2, 2, 2)], table(8, 2, 2, 2))).toEqual([
      table(8, 2, 2, 2),
      table(9, 0, 2, 2),
    ]);
  });

  it("preserves the grabbed cell and clamps to the nearest edge", () => {
    const big = table(8, 0, 2, 3);
    expect(anchorAt(big, 17, 1, 2, 4)).toBe(6);
    expect(anchorAt(big, 0, 1, 2, 4)).toBe(0);
    expect(anchorAt(big, 9, 0, 0, 4)).toBe(8);
  });

  it("uses the gap midpoint and fixed cells even while a tile is sliding", () => {
    // 5 × 3 cells of 100 × 80, with 12px gaps.
    const cell = (x: number, y: number) => dropCell(x, y, 548, 92, 12, 3);
    expect(cell(0, 0)).toBe(0);
    expect(cell(105, 85)).toBe(0);
    expect(cell(106, 86)).toBe(6);
    expect(cell(547, 263)).toBe(14);
    expect(cell(548, 250)).toBeNull();
    expect(cell(0, 264)).toBeNull();
    expect(cell(-1, 80)).toBeNull();
    expect(cell(10, -1)).toBeNull();
  });

  it("lets a tall table start in the spare row and clamps its bottom edge", () => {
    const tall = table(8, 0, 1, 2);
    const dropRows = 3 + tall.rows - 1;
    const cell = (y: number) => dropCell(50, y, 548, 92, 12, dropRows);
    expect(anchorAt(tall, cell(224)!, 0, 0, dropRows)).toBe(10);
    expect(anchorAt(tall, cell(316)!, 0, 0, dropRows)).toBe(10);
    expect(anchorAt(tall, cell(316)!, 0, 1, dropRows)).toBe(10);
    expect(cell(356)).toBeNull();
  });
});
