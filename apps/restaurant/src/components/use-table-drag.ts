import { useEffect, useRef, useState, type PointerEvent } from "react";
import { COLUMNS, type Placement } from "#/lib/table-grid";
import { anchorAt, dropCell, resize, type Edge } from "#/lib/table-layout";

type Preview = { table: Placement; target: Placement | null; edge?: Edge };

interface Gesture {
  id: number;
  tile: HTMLButtonElement;
  board: HTMLElement;
  table: Placement;
  edge?: Edge;
  grabCol: number;
  grabRow: number;
  boardTop: number;
  boardLeft: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  gap: number;
  dropRows: number;
  lifted: boolean;
  frame?: number;
}

/**
 * The captured tile follows the pointer directly. React only needs to render
 * when the destination changes. The caller's draft changes once, on drop.
 */
export function useTableDrag(onDrop: (preview: Preview) => void) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);

  function cancel() {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = null;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    if (drag.tile.hasPointerCapture(drag.id)) drag.tile.releasePointerCapture(drag.id);
    setPreview(null);
  }

  function cancelPointer(event: PointerEvent<HTMLButtonElement>) {
    if (gesture.current?.id === event.pointerId) cancel();
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") cancel();
    }
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape);
      cancel();
    };
  }, []);

  function start(event: PointerEvent<HTMLButtonElement>, table: Placement, edge?: Edge) {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    const tile = event.currentTarget;
    const board = tile.closest<HTMLElement>(".floor-grid")!;
    const bounds = board.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(board).gap);
    const rect = tile.getBoundingClientRect();
    suppressClick.current = false;
    tile.setPointerCapture(event.pointerId);
    gesture.current = {
      id: event.pointerId,
      tile,
      board,
      table,
      edge,
      grabCol: Math.floor(
        ((event.clientX - rect.left + gap / 2) * table.columns) / (rect.width + gap),
      ),
      grabRow: Math.floor(
        ((event.clientY - rect.top + gap / 2) * table.rows) / (rect.height + gap),
      ),
      boardTop: bounds.top,
      boardLeft: bounds.left,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top + (event.pointerType === "touch" ? 22 : 8),
      gap,
      // Include the space for the entire table before the first preview renders.
      dropRows: Number(board.dataset.rows) + table.rows - 1,
      lifted: false,
    };
  }

  function place(drag: Gesture, clientX: number, clientY: number) {
    const bounds = drag.board.getBoundingClientRect();
    const x = clientX - bounds.left;
    const y = clientY - bounds.top;
    const { edge, table, gap, dropRows } = drag;
    const rowPitch = (bounds.height + gap) / Number(drag.board.dataset.rows);
    if (edge) {
      const horizontal = edge === "left" || edge === "right";
      const delta = horizontal
        ? (x - (drag.startX - drag.boardLeft)) / ((bounds.width + gap) / COLUMNS)
        : (y - (drag.startY - drag.boardTop)) / rowPitch;
      return resize(table, edge, Math.round(delta));
    }
    drag.tile.style.setProperty("--drag-x", `${x - drag.offsetX}px`);
    drag.tile.style.setProperty("--drag-y", `${y - drag.offsetY}px`);
    const cell = dropCell(x, y, bounds.width, rowPitch, gap, dropRows);
    if (cell === null) return null;
    const position = anchorAt(table, cell, drag.grabCol, drag.grabRow, dropRows);
    return { ...table, position };
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.id) return;
    const { clientX, clientY } = event;
    if (!drag.lifted) {
      if (Math.hypot(clientX - drag.startX, clientY - drag.startY) < 6) return;
      drag.lifted = true;
      suppressClick.current = true;
    }
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);

    function track(active: Gesture) {
      const target = place(active, clientX, clientY);
      setPreview((prev) =>
        prev &&
        prev.target?.position === target?.position &&
        prev.target?.columns === target?.columns &&
        prev.target?.rows === target?.rows
          ? prev
          : { table: active.table, edge: active.edge, target },
      );
      // Keep the grabbed point under the finger while reaching off-screen rows.
      const edge = 56;
      const dy = Math.min(0, clientY - edge) + Math.max(0, clientY - innerHeight + edge);
      if (
        dy &&
        active.edge !== "left" &&
        active.edge !== "right" &&
        clientX >= 0 &&
        clientX < innerWidth
      ) {
        const before = window.scrollY;
        window.scrollBy(0, Math.sign(dy) * Math.min(14, Math.ceil(Math.abs(dy) / 4)));
        if (window.scrollY !== before)
          active.frame = requestAnimationFrame(() => track(active));
      }
    }
    track(drag);
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.id) return;
    const target = drag.lifted ? place(drag, event.clientX, event.clientY) : null;
    cancel();
    if (target) onDrop({ table: drag.table, edge: drag.edge, target });
  }

  return {
    preview,
    onClickCapture(event: React.MouseEvent) {
      // A keyboard or second-pointer click must not unmount the captured handle.
      if (gesture.current) event.stopPropagation();
    },
    handlers(table: Placement, select?: () => void, edge?: Edge) {
      return {
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) =>
          start(event, table, edge),
        onPointerMove: move,
        onPointerUp: finish,
        onPointerCancel: cancelPointer,
        onLostPointerCapture: cancelPointer,
        onClick: (event: React.MouseEvent) => {
          if (!event.detail || !suppressClick.current) select?.();
        },
      };
    },
  };
}
