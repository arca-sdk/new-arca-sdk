import { useEffect, useState, type CSSProperties } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { Pencil } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@arca-sdk/ui/components/dialog";
import type { api } from "../../convex/_generated/api";
import { describe, TileContent, placementProps } from "./table-tile";
import type { Floor, FloorTable, Section } from "#/lib/table-layout";
import { COLUMNS } from "#/lib/table-grid";
import { SectionAction } from "./section-action";
import { LayoutEditor } from "./layout-editor";

export type FloorProps = {
  floor: Floor;
  section: Section;
  openTable: (args: FunctionArgs<typeof api.orders.openTable>) => Promise<unknown>;
  saveLayoutDraft: (
    args: FunctionArgs<typeof api.tables.saveLayoutDraft>,
  ) => Promise<FunctionReturnType<typeof api.tables.saveLayoutDraft>>;
  saveLayout: (args: FunctionArgs<typeof api.tables.saveLayout>) => Promise<unknown>;
};

function revealSection(tab: HTMLDivElement | null) {
  const nav = tab?.parentElement;
  if (tab && nav && tab.offsetLeft + tab.offsetWidth > nav.clientWidth) {
    nav.scrollLeft = tab.offsetLeft;
  }
}

export function TableFloor(props: FloorProps) {
  const { floor, section } = props;
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const cashier = floor.role === "cashier";
  const counts = { available: 0, occupied: 0, bill_requested: 0 };
  for (const table of section.tables) counts[table.state]++;

  return (
    <section
      className="table-floor"
      aria-label="Mesas"
      style={{ "--grid-columns": COLUMNS } as CSSProperties}
    >
      {editing && cashier ? (
        <LayoutEditor {...props} now={now} close={() => setEditing(false)} />
      ) : (
        <>
          <div className="floor-header">
            <nav className="floor-sections" aria-label="Secciones">
              {floor.sections.map((area) => {
                const active = area._id === section._id;
                return (
                  <div
                    key={area._id}
                    className="floor-section"
                    data-current={active}
                    ref={active ? revealSection : undefined}
                  >
                    <Link
                      to="/"
                      search={{ section: area._id }}
                      replace
                      resetScroll={false}
                    >
                      <span className="truncate" title={area.name}>{area.name}</span>
                      <span className="floor-section-count">{area.tables.length}</span>
                    </Link>
                    {active && cashier && <SectionAction floor={floor} section={area} />}
                  </div>
                );
              })}
            </nav>
            {cashier && <SectionAction floor={floor} />}
            {cashier && (
              <Button
                className="ml-auto"
                variant="secondary"
                size="lg"
                onClick={() => setEditing(true)}
              >
                <Pencil />
                {section.draft ? (
                  <span>Retomar<span className="floor-draft-label"> borrador</span></span>
                ) : "Editar"}
              </Button>
            )}
          </div>
          <div className="floor-counts">
            <span data-state="available">
              <b>{counts.available}</b> {counts.available === 1 ? "libre" : "libres"}
            </span>
            <span data-state="occupied">
              <b>{counts.occupied}</b> {counts.occupied === 1 ? "ocupada" : "ocupadas"}
            </span>
            <span data-state="bill_requested">
              <b>{counts.bill_requested}</b>{" "}
              {counts.bill_requested === 1 ? "cuenta pedida" : "cuentas pedidas"}
            </span>
          </div>
          {section.tables.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Sin mesas en esta sección.
              {cashier && (section.draft
                ? " Tocá Retomar borrador para seguir editando."
                : " Tocá Editar para agregar una.")}
            </p>
          ) : (
            <>
              <TableGrid section={section} now={now} openTable={props.openTable} />
              <p className="floor-hint">Tocá una mesa para abrirla o ver la comanda.</p>
            </>
          )}
        </>
      )}
    </section>
  );
}

function TableGrid({
  section,
  now,
  openTable,
}: Pick<FloorProps, "section" | "openTable"> & { now: number }) {
  const navigate = useNavigate();
  const [selectedId, setSelectedId] = useState<FloorTable["_id"] | null>(null);
  const open = useMutation({ mutationFn: openTable });
  const selected = section.tables.find((table) => table._id === selectedId);

  // A live floor update can arrive before our own mutation resolves.
  if (selectedId && selected?.state !== "available" && !open.isPending) {
    setSelectedId(null);
  }

  function confirm(destination: "floor" | "order") {
    if (!selected || open.isPending) return;
    const tableId = selected._id;
    open.mutate(
      { tableId },
      {
        onSuccess: () => {
          setSelectedId(null);
          if (destination === "order") {
            void navigate({ to: "/table/$tableId", params: { tableId } });
          }
        },
      },
    );
  }

  return (
    <>
      <div className="floor-grid">
        {section.tables
          .slice()
          .sort((a, b) => a.position - b.position)
          .map((table) => {
            const label = describe(table);
            const tile = {
              ...placementProps(table),
              className: "floor-tile",
              "data-state": table.state,
              "aria-label": label,
              title: label,
            };
            const content = <TileContent number={table.number} table={table} now={now} />;
            return table.state === "available" ? (
              <button
                key={table._id}
                {...tile}
                type="button"
                aria-haspopup="dialog"
                onClick={() => {
                  open.reset();
                  setSelectedId(table._id);
                }}
              >
                {content}
              </button>
            ) : (
              <Link
                key={table._id}
                {...tile}
                to="/table/$tableId"
                params={{ tableId: table._id }}
              >
                {content}
              </Link>
            );
          })}
      </div>
      {selected && (
        <Dialog
          open
          onOpenChange={(visible) => {
            if (!visible && !open.isPending) setSelectedId(null);
          }}
        >
          <DialogContent className="sm:max-w-sm" showCloseButton={!open.isPending}>
            <DialogHeader>
              <DialogTitle>Mesa {selected.number}</DialogTitle>
              <DialogDescription>{section.name} · Libre</DialogDescription>
            </DialogHeader>
            {open.isError && (
              <p role="alert" className="text-sm text-destructive">
                No se pudo abrir la mesa. Volvé a intentarlo.
              </p>
            )}
            <DialogFooter className="flex-col">
              <Button size="lg" disabled={open.isPending} onClick={() => confirm("floor")}>
                {open.isPending ? "Abriendo…" : "Abrir mesa"}
              </Button>
              <Button
                size="lg"
                variant="outline"
                disabled={open.isPending}
                onClick={() => confirm("order")}
              >
                Abrir y ver comanda
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
