import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { Pencil } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import type { api } from "../../convex/_generated/api";
import { describe, TileContent, placementProps } from "./table-tile";
import { type Floor, type Section } from "#/lib/table-layout";
import { COLUMNS } from "#/lib/table-grid";
import { LayoutEditor } from "./layout-editor";

export type FloorProps = {
  floor: Floor;
  section: Section;
  saveLayoutDraft: (
    args: FunctionArgs<typeof api.tables.saveLayoutDraft>,
  ) => Promise<FunctionReturnType<typeof api.tables.saveLayoutDraft>>;
  saveLayout: (args: FunctionArgs<typeof api.tables.saveLayout>) => Promise<unknown>;
};

function revealSection(link: HTMLAnchorElement | null) {
  const nav = link?.parentElement;
  if (link && nav && link.offsetLeft + link.offsetWidth > nav.clientWidth) {
    nav.scrollLeft = link.offsetLeft;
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
              {floor.sections.map((area) => (
                <Link
                  key={area._id}
                  to="/"
                  search={{ section: area._id }}
                  replace
                  resetScroll={false}
                  data-current={area._id === section._id}
                  ref={area._id === section._id ? revealSection : undefined}
                >
                  {area.name}
                  <span>{area.tables.length}</span>
                </Link>
              ))}
            </nav>
            {cashier && (
              <Button variant="secondary" size="lg" onClick={() => setEditing(true)}>
                <Pencil /> {section.draft ? "Retomar borrador" : "Editar"}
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
              Sin mesas en esta sección.{cashier && " Tocá Editar para agregar una."}
            </p>
          ) : (
            <div className="floor-grid">
              {section.tables
                .slice()
                .sort((a, b) => a.position - b.position)
                .map((table) => {
                  const label = describe(table);
                  return (
                    <Link
                      key={table._id}
                      className="floor-tile"
                      {...placementProps(table)}
                      data-state={table.state}
                      to="/table/$tableId"
                      params={{ tableId: table._id }}
                      aria-label={label}
                      title={label}
                    >
                      <TileContent number={table.number} table={table} now={now} />
                    </Link>
                  );
                })}
            </div>
          )}
          <p className="floor-hint">Tocá una mesa para ver la comanda.</p>
        </>
      )}
    </section>
  );
}
