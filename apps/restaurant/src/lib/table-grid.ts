/** Shared geometry for the editor and the Convex layout transaction. */
export const COLUMNS = 5;
export const MAX_HEIGHT = 4;

/** Store coordinates so widening the grid doesn't move a table to another row. */
export function coordinates(index: number) {
  return { row: Math.floor(index / COLUMNS), column: index % COLUMNS };
}

export function gridIndex(position: number | { row: number; column: number }) {
  if (typeof position === "number") {
    const oldWidth = 4;
    return Math.floor(position / oldWidth) * COLUMNS + (position % oldWidth);
  }
  return position.row * COLUMNS + position.column;
}

export type Placement = {
  number: number;
  position: number;
  columns: number;
  rows: number;
};

export function validSize({ position, columns, rows }: Placement) {
  return (
    Number.isInteger(position) &&
    position >= 0 &&
    Number.isInteger(columns) &&
    columns >= 1 &&
    (position % COLUMNS) + columns <= COLUMNS &&
    Number.isInteger(rows) &&
    rows >= 1 &&
    rows <= MAX_HEIGHT
  );
}

export function cellsOf({ position, columns, rows }: Placement) {
  const cells: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      cells.push(position + row * COLUMNS + col);
    }
  }
  return cells;
}

/** Each cell has at most one owner, even when the top-left cells differ. */
export function occupancy(layout: Placement[]) {
  const cells = new Map<number, number>();
  for (const table of layout) {
    if (!validSize(table)) return null;
    for (const cell of cellsOf(table)) {
      if (cells.has(cell)) return null;
      cells.set(cell, table.number);
    }
  }
  return cells;
}

export function firstEmpty(cells: Map<number, number>) {
  let position = 0;
  while (cells.has(position)) position++;
  return position;
}
