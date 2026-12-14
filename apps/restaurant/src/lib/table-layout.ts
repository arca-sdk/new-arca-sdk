import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import {
  COLUMNS,
  MAX_HEIGHT,
  cellsOf,
  occupancy,
  validSize,
  type Placement,
} from "./table-grid";

export type Floor = FunctionReturnType<typeof api.tables.listFloor>;
export type Section = Floor["sections"][number];
export type FloorTable = Section["tables"][number];
export type Slots = FunctionArgs<typeof api.tables.saveLayout>["slots"];
export type Edge = "left" | "right" | "top" | "bottom";

export function toSlots(tables: Placement[]): Slots {
  const slots: Slots = [];
  for (const { position, number, columns, rows } of tables) {
    slots[position] = columns === 1 && rows === 1 ? number : { number, columns, rows };
  }
  return Array.from(slots, (value) => value ?? null);
}

export function bottom(table: Placement) {
  return Math.floor(table.position / COLUMNS) + table.rows;
}

/** A move can displace one neighbor if both rectangles fit. Resizing never
 * moves other tables. Preview and release always use this same calculation. */
export function arrange(layout: Placement[], target: Placement) {
  const source = layout.find((item) => item.number === target.number);
  if (!source || !validSize(target)) return null;
  const resizing = source.columns !== target.columns || source.rows !== target.rows;
  if (source.position === target.position && !resizing) return layout;

  const covered = new Set(cellsOf(target));
  const displaced = layout.find(
    (item) => item !== source && cellsOf(item).some((cell) => covered.has(cell)),
  );
  if (displaced && resizing) return null;
  const next = layout.map((item) => {
    if (item === source) return target;
    if (item === displaced) return { ...item, position: source.position };
    return item;
  });
  return occupancy(next) ? next : null;
}

/** Keep the opposite edge fixed, even when pulling from the top or left. */
export function resize(table: Placement, edge: Edge, delta: number): Placement {
  const { position, columns, rows } = table;
  const x = position % COLUMNS;
  const y = Math.floor(position / COLUMNS);
  switch (edge) {
    case "left": {
      const shift = Math.max(-x, Math.min(columns - 1, delta));
      return { ...table, position: position + shift, columns: columns - shift };
    }
    case "right":
      return { ...table, columns: Math.max(1, Math.min(COLUMNS - x, columns + delta)) };
    case "top": {
      const shift = Math.max(-y, rows - MAX_HEIGHT, Math.min(rows - 1, delta));
      return { ...table, position: position + shift * COLUMNS, rows: rows - shift };
    }
    case "bottom":
      return { ...table, rows: Math.max(1, Math.min(MAX_HEIGHT, rows + delta)) };
  }
}

/** Hit-test the stationary grid, never a table that's currently sliding. */
export function dropCell(
  x: number,
  y: number,
  width: number,
  rowPitch: number,
  gap: number,
  dropRows: number,
) {
  const dropHeight = rowPitch * dropRows - gap;
  if (x < 0 || y < 0 || x >= width || y >= dropHeight) return null;
  const col = Math.floor(((x + gap / 2) * COLUMNS) / (width + gap));
  const row = Math.floor((y + gap / 2) / rowPitch);
  return row * COLUMNS + col;
}

/** The grabbed cell stays under the finger, including on a wide or tall table. */
export function anchorAt(
  table: Placement,
  cell: number,
  grabCol: number,
  grabRow: number,
  dropRows: number,
) {
  const col = Math.max(0, Math.min(COLUMNS - table.columns, (cell % COLUMNS) - grabCol));
  const row = Math.max(
    0,
    Math.min(dropRows - table.rows, Math.floor(cell / COLUMNS) - grabRow),
  );
  return row * COLUMNS + col;
}
