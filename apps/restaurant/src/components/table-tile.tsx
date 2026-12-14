import type { CSSProperties } from "react";
import { coordinates, type Placement } from "#/lib/table-grid";
import { Clock3, ReceiptText } from "lucide-react";
import { formatCents } from "@arca-sdk/core/format";
import { formatTime } from "#/lib/format";
import type { FloorTable } from "#/lib/table-layout";

/** Keep the dimensions and location available to keyboard and screen reader users. */
export function placementProps({ position, columns, rows }: Placement) {
  const { row, column: col } = coordinates(position);
  return {
    "aria-description": `Fila ${row + 1}, columna ${col + 1}. Tamaño ${columns} por ${rows}.`,
    style: {
      "--col": col,
      "--row": row,
      "--cols": columns,
      "--rows": rows,
    } as CSSProperties,
  };
}

const labels = {
  available: "Libre",
  occupied: "Ocupada",
  bill_requested: "Cuenta pedida",
};

export function describe(table: FloorTable) {
  const { summary } = table;
  const label = `Mesa ${table.number} · ${labels[table.state]}`;
  if (!summary) return label;
  return [
    label,
    `${summary.itemsCount} ${summary.itemsCount === 1 ? "ítem" : "ítems"}`,
    formatCents(summary.totalCents),
    `Abierta ${formatTime(summary.openedAt)}`,
    summary.billRequestedAt && `Cuenta ${formatTime(summary.billRequestedAt)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function TileContent({
  number,
  table,
  now,
}: {
  number: number;
  table?: FloorTable;
  now: number;
}) {
  const minutes = table?.summary
    ? Math.max(0, Math.floor((now - table.summary.openedAt) / 60_000))
    : 0;
  return (
    <>
      <strong data-digits={String(number).length}>{number}</strong>
      {table?.state === "bill_requested" ? (
        <span>
          <ReceiptText /> Cuenta
        </span>
      ) : table?.state === "occupied" ? (
        <span>
          <Clock3 />
          {minutes < 100
            ? `${minutes} min`
            : `${Math.floor(minutes / 60)} h ${minutes % 60}`}
        </span>
      ) : null}
    </>
  );
}
