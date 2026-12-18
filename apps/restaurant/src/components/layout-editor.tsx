import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ConvexError } from "convex/values";
import { ArrowLeft, Check, Minus, Move, Plus, Trash2, Undo2, X } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import { Field, FieldLabel } from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import { COLUMNS, firstEmpty, occupancy, type Placement } from "#/lib/table-grid";
import { arrange, bottom, resize, toSlots, type Edge } from "#/lib/table-layout";
import type { FloorProps } from "./table-floor";
import { describe, TileContent, placementProps } from "./table-tile";
import { useTableDrag } from "./use-table-drag";

export function LayoutEditor({
  floor,
  section,
  saveLayout,
  saveLayoutDraft,
  now,
  close,
}: FloorProps & { now: number; close: () => void }) {
  const [initial] = useState(section);
  const version = initial.draft?.layoutVersion ?? initial.layoutVersion;
  // Queued writes need the latest ID before React renders. Keep the same
  // acknowledgment in state so a later failed mutation doesn't erase it.
  const [savedId, setSavedId] = useState(initial.draft?._id);
  const draftId = useRef(savedId);
  const [history, setHistory] = useState<Placement[][]>(() => [
    initial.draft?.layout ?? initial.tables,
  ]);
  const [discarding, setDiscarding] = useState(false);
  const [selection, setSelection] = useState<{
    number: number;
    mode: "edit" | "move";
  } | null>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  // Keep editing responsive while writes run in order. Listo and discard use
  // the same queue so neither can be overtaken by an earlier autosave.
  const save = useMutation({
    scope: { id: `layout:${floor.userId}:${section._id}` },
    networkMode: "always",
    mutationFn: async (
      action:
        | { kind: "draft"; layout: Placement[] | null }
        | { kind: "publish"; layout: Placement[] }
        | { kind: "discard" },
    ) => {
      const args = {
        sectionId: section._id,
        layoutVersion: version,
        draftId: draftId.current,
      };
      if (action.kind === "publish") {
        await saveLayout({ ...args, slots: toSlots(action.layout) });
        return;
      }
      const slots =
        action.kind === "discard" || !action.layout ? null : toSlots(action.layout);
      const id = await saveLayoutDraft({ ...args, slots });
      draftId.current = id ?? undefined;
      setSavedId(draftId.current);
    },
    onSuccess: (_, action) => {
      if (action.kind !== "draft") close();
    },
  });
  const finishing = save.isPending && save.variables.kind !== "draft";
  const hasChanges = !!initial.draft || history.length > 1;
  const replaced = !save.isPending && savedId !== section.draft?._id;
  const layout = history[history.length - 1]!;
  const cells = occupancy(layout)!;
  const tables = new Map(section.tables.map((table) => [table.number, table]));
  const chosen = layout.find((t) => t.number === selection?.number);
  const moveMode = selection?.mode === "move";
  const canRemove =
    chosen && (tables.get(chosen.number)?.state ?? "available") === "available";
  const stale = version !== section.layoutVersion;
  const rows = Math.max(3, ...layout.map((t) => bottom(t) + 1));

  function change(next: Placement[] | null, keep: number | null = null) {
    if (stale || replaced || finishing) return;
    setBlocked(!next);
    if (!next || next === layout) return;
    setHistory([...history, next]);
    setSelection(keep === null ? null : { number: keep, mode: "edit" });
    save.mutate({ kind: "draft", layout: next });
  }

  const { preview, handlers, onClickCapture } = useTableDrag(
    ({ table, target, edge }) => {
      if (target) change(arrange(layout, target), edge ? table.number : null);
    },
  );
  const moving = preview && !preview.edge ? preview.table : null;
  const target = preview?.target;
  const proposed = target ? arrange(layout, target) : layout;
  const shown = proposed ?? layout;
  // Extra rows during a gesture let the last table grow downwards and
  // let the user drop a tall table into the spare row in one movement.
  const visibleRows = Math.max(
    rows + (moving ? moving.rows - 1 : 0),
    preview?.edge && target ? bottom(target) + 1 : 0,
    ...shown.map(bottom),
  );
  const frame = chosen && !moving ? shown.find((t) => t.number === chosen.number) : null;

  function select(position: number) {
    setBlocked(false);
    const number = cells.get(position);
    if (chosen && chosen.number === number) setSelection(null);
    else if (chosen && moveMode) change(arrange(layout, { ...chosen, position }));
    else if (number) setSelection({ number, mode: "edit" });
    else setAdding(position);
  }

  function toggleMove() {
    if (!chosen) return;
    setBlocked(false);
    setSelection({ number: chosen.number, mode: moveMode ? "edit" : "move" });
  }

  function hint() {
    if (!proposed || (!preview && blocked))
      return "No hay espacio. Liberá las celdas contiguas o mové la mesa.";
    if (preview) {
      if (!target) return "Soltá fuera de la grilla para cancelar.";
      if (preview.edge)
        return `Mesa ${target.number} · ${target.columns} × ${target.rows}`;
      const other = shown.find(
        (t) => t.number !== target.number && t.position === preview.table.position,
      );
      return other
        ? `Intercambiar mesas ${target.number} y ${other.number}`
        : `Moviendo mesa ${target.number}`;
    }
    if (chosen && moveMode)
      return `Tocá un espacio libre para mover la mesa ${chosen.number} u otra mesa para intercambiarlas.`;
    if (chosen)
      return "Arrastrá los bordes para ajustar el tamaño o tocá Mover para elegir un destino.";
    return "Arrastrá para mover. Tocá una mesa para cambiar su tamaño o un espacio vacío para agregar una.";
  }

  function draftStatus() {
    if (finishing) return null;
    if (save.isPending) return "Guardando borrador…";
    if (replaced || stale) return "Borrador desactualizado";
    if (save.isError) {
      if (save.variables.kind !== "draft") return null;
      return (
        <Button
          variant="link"
          size="xs"
          onClick={() =>
            save.mutate({ kind: "draft", layout: hasChanges ? layout : null })
          }
        >
          Reintentar guardar borrador
        </Button>
      );
    }
    return hasChanges
      ? "Borrador guardado"
      : "Solo vos ves los cambios hasta tocar Listo";
  }

  const error =
    save.error instanceof ConvexError
      ? String(save.error.data)
      : save.error && "No se pudieron guardar los cambios. Intentá de nuevo.";

  return (
    <fieldset
      disabled={finishing}
      className="min-w-0"
      onClickCapture={onClickCapture}
      onKeyDown={(event) => {
        if (event.key === "Escape" && moveMode && !preview) toggleMove();
      }}
    >
      <div className="floor-header">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Volver al salón"
          disabled={!!preview || save.isPending}
          onClick={close}
        >
          <ArrowLeft />
        </Button>
        <strong className="min-w-0 truncate">{section.name}</strong>
        <Button
          variant="secondary"
          size="lg"
          className="ml-auto"
          disabled={!!preview || stale || replaced || !hasChanges}
          onClick={() => save.mutate({ kind: "publish", layout })}
        >
          <Check />{" "}
          {finishing && save.variables.kind === "publish" ? "Publicando…" : "Listo"}
        </Button>
      </div>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-1 px-3 pt-2 text-xs text-muted-foreground">
        <span role="status">{draftStatus()}</span>
        {(hasChanges || save.isError) && !replaced && (
          <Button
            variant="ghost"
            size="xs"
            disabled={!!preview}
            onClick={() => setDiscarding(true)}
          >
            Descartar cambios
          </Button>
        )}
      </div>
      {!finishing && (error || stale || replaced) && (
        <p className="mx-3 mt-2 text-center text-sm text-destructive" role="alert">
          {replaced
            ? "Cambió tu borrador en otro dispositivo. Volvé a abrir el editor."
            : stale
              ? hasChanges
                ? "Cambió la distribución del salón. Descartá este borrador para empezar de nuevo."
                : "Cambió la distribución del salón. Volvé a abrir el editor."
              : error}
        </p>
      )}
      {discarding && !replaced && (
        <Dialog open onOpenChange={setDiscarding}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>¿Descartar los cambios de {section.name}?</DialogTitle>
            </DialogHeader>
            <p className="text-sm">Se eliminará tu borrador. El salón seguirá igual.</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDiscarding(false)}>
                Cancelar
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setDiscarding(false);
                  save.mutate({ kind: "discard" });
                }}
              >
                Descartar cambios
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <fieldset className="min-w-0" disabled={stale || replaced}>
        <div className="flex flex-wrap items-center justify-center gap-2 py-4">
          {moveMode ? (
            <strong className="text-sm">Mesa {chosen?.number}</strong>
          ) : (
            <>
              <Button
                size="lg"
                disabled={!!preview}
                aria-label="Agregar mesa"
                onClick={() => setAdding(firstEmpty(cells))}
              >
                <Plus /> Mesa
              </Button>
              <Button
                variant="outline"
                size="lg"
                aria-label="Deshacer"
                disabled={!!preview || history.length === 1}
                onClick={() => {
                  setHistory(history.slice(0, -1));
                  setBlocked(false);
                  setSelection(null);
                  save.mutate({
                    kind: "draft",
                    layout:
                      history.length === 2 && !initial.draft
                        ? null
                        : history[history.length - 2]!,
                  });
                }}
              >
                <Undo2 />
                <span className="hidden sm:inline">Deshacer</span>
              </Button>
            </>
          )}
          <Button
            variant={moveMode ? "default" : "outline"}
            size="lg"
            disabled={!!preview || !chosen}
            onClick={toggleMove}
          >
            {moveMode ? <X /> : <Move />}
            {moveMode ? "Cancelar movimiento" : "Mover"}
          </Button>
          {!moveMode && (
            <Button
              variant="destructive"
              size="lg"
              aria-label="Quitar"
              disabled={!!preview || !canRemove}
              onClick={() =>
                change(layout.filter((table) => table.number !== selection?.number))
              }
            >
              <Trash2 /> <span className="hidden sm:inline">Quitar</span>
            </Button>
          )}
        </div>
        <div className="floor-grid" data-rows={visibleRows}>
          {/* Stable DOM order allows a displaced table to finish sliding on release. */}
          {layout.map((item, index) => {
            const { number, position } = item;
            const table = tables.get(number);
            const label = table ? describe(table) : `Mesa ${number} · Nueva`;
            const lifted = moving?.number === number;
            const rect = lifted ? item : shown[index]!;
            return (
              <button
                key={number}
                type="button"
                className="floor-tile floor-tile-edit"
                data-new={!table}
                data-state={table?.state ?? "available"}
                data-lifted={lifted}
                data-displaced={!!moving && !lifted && rect.position !== position}
                aria-pressed={!moving && chosen?.number === number}
                aria-label={
                  moveMode && chosen
                    ? chosen.number === number
                      ? `Cancelar movimiento de mesa ${number}`
                      : `Intercambiar mesas ${chosen.number} y ${number}`
                    : label
                }
                {...placementProps(rect)}
                {...handlers(item, () => select(position))}
              >
                <TileContent number={number} table={table} now={now} />
              </button>
            );
          })}
          {Array.from({ length: visibleRows * COLUMNS }, (_, index) => {
            if (cells.has(index))
              return <div key={index} className="floor-cell" aria-hidden />;
            return (
              <button
                key={index}
                type="button"
                className="floor-cell"
                aria-label={`${moveMode ? "Mover mesa" : "Agregar mesa"}, fila ${Math.floor(index / COLUMNS) + 1}, columna ${(index % COLUMNS) + 1}`}
                onClick={() => select(index)}
              >
                {moveMode || moving ? <Move /> : <Plus />}
              </button>
            );
          })}
          {target && (moving || !proposed) && (
            <div
              aria-hidden
              className="floor-target"
              data-target="true"
              data-invalid={!proposed}
              {...placementProps(target)}
            />
          )}
          {chosen && frame && (
            <div
              role="group"
              aria-label="Bordes de la mesa"
              className="resize-frame"
              {...placementProps(frame)}
            >
              {!moveMode &&
                edges.map(({ edge, name }) => (
                  <button
                    key={edge}
                    type="button"
                    className="resize-handle"
                    data-edge={edge}
                    aria-label={`Ajustar borde ${name}`}
                    tabIndex={-1}
                    {...handlers(chosen, undefined, edge)}
                  />
                ))}
            </div>
          )}
        </div>
        <div className="floor-hint">
          {chosen && frame && !moveMode && (
            <SizeControls
              table={chosen}
              frame={frame}
              layout={layout}
              disabled={!!preview}
              onChange={(next) => change(next, chosen.number)}
            />
          )}
          <p
            role="status"
            className={
              !proposed || (blocked && !preview) ? "text-destructive" : undefined
            }
          >
            {hint()}
          </p>
        </div>
      </fieldset>
      {adding !== null && !stale && !replaced && (
        <AddTableDialog
          numbers={layout.map((t) => t.number)}
          taken={floor.sections.flatMap((s) =>
            s._id === section._id ? [] : s.tables.map((t) => t.number),
          )}
          close={() => setAdding(null)}
          add={(number) => {
            change([...layout, { number, position: adding, columns: 1, rows: 1 }]);
            setAdding(null);
          }}
        />
      )}
    </fieldset>
  );
}

const edges = [
  { edge: "left", name: "izquierdo" },
  { edge: "right", name: "derecho" },
  { edge: "top", name: "superior" },
  { edge: "bottom", name: "inferior" },
] as const;

function SizeControls({
  table,
  frame,
  layout,
  disabled,
  onChange,
}: {
  table: Placement;
  frame: Placement;
  layout: Placement[];
  disabled: boolean;
  onChange: (layout: Placement[]) => void;
}) {
  function step(edge: Edge, delta: number) {
    const next = arrange(layout, resize(table, edge, delta));
    return next === layout ? null : next;
  }

  function control(label: string, count: number, end: Edge, start: Edge) {
    const smaller = step(end, -1);
    const larger = step(end, 1) ?? step(start, -1);
    return (
      <div className="flex items-center gap-1">
        <span className="mr-1">{label}</span>
        <Button
          variant="outline"
          size="icon"
          aria-label={`Reducir ${label.toLowerCase()}`}
          disabled={disabled || !smaller}
          onClick={() => smaller && onChange(smaller)}
        >
          <Minus />
        </Button>
        <b className="w-4">{count}</b>
        <Button
          variant="outline"
          size="icon"
          aria-label={`Aumentar ${label.toLowerCase()}`}
          disabled={disabled || !larger}
          onClick={() => larger && onChange(larger)}
        >
          <Plus />
        </Button>
      </div>
    );
  }

  return (
    <div className="mb-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-foreground">
      <strong className="hidden sm:inline">Mesa {table.number}</strong>
      {control("Ancho", frame.columns, "right", "left")}
      {control("Alto", frame.rows, "bottom", "top")}
    </div>
  );
}

function AddTableDialog({
  numbers,
  taken,
  close,
  add,
}: {
  numbers: number[];
  taken: number[];
  close: () => void;
  add: (number: number) => void;
}) {
  const used = new Set([...numbers, ...taken]);
  const [value, setValue] = useState(() => {
    let next = Math.max(0, ...numbers) + 1;
    while (used.has(next)) next++;
    if (next > 9999) {
      next = 1;
      while (used.has(next)) next++;
    }
    return String(next);
  });
  const valid = /^\d{1,4}$/.test(value) && Number(value) > 0;
  const duplicate = used.has(Number(value));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Agregar mesa</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !duplicate) add(Number(value));
          }}
        >
          <Field>
            <FieldLabel htmlFor="table-number">Número de mesa</FieldLabel>
            <Input
              id="table-number"
              inputMode="numeric"
              autoFocus
              autoComplete="off"
              onFocus={(event) => event.currentTarget.select()}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-invalid={!valid || duplicate}
            />
            {(!valid || duplicate) && (
              <p className="text-sm text-destructive" role="alert">
                {duplicate
                  ? `Ya existe la mesa ${Number(value)}.`
                  : "Usá un número entre 1 y 9999."}
              </p>
            )}
          </Field>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={close}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!valid || duplicate}>
              Agregar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
