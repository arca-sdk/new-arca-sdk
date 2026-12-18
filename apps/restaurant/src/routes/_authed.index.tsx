import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
import { TableFloor } from "#/components/table-floor";

export const Route = createFileRoute("/_authed/")({
  validateSearch: (search): { section?: string } =>
    typeof search.section === "string" ? { section: search.section } : {},
  component: FloorPage,
});

function FloorPage() {
  return (
    <Authenticated>
      <Floor />
    </Authenticated>
  );
}

function Floor() {
  const { section } = Route.useSearch();
  const { data: floor } = useQuery(convexQuery(api.tables.listFloor, {}));
  const openTable = useConvexMutation(api.orders.openTable);
  const saveLayoutDraft = useConvexMutation(api.tables.saveLayoutDraft);
  const saveLayout = useConvexMutation(api.tables.saveLayout);

  if (!floor) {
    return <p className="text-sm text-muted-foreground">Cargando salón…</p>;
  }

  const current =
    floor.sections.find((s) => s._id === section) ?? floor.sections[0];
  if (!current) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        Todavía no hay secciones ni mesas.{" "}
        {floor.role === "cashier" ? (
          <>
            Armá el salón desde{" "}
            <Link
              to="/manage"
              className="font-medium text-foreground underline"
            >
              Salón
            </Link>
            .
          </>
        ) : (
          "Pedile al cajero que arme el salón."
        )}
      </div>
    );
  }

  return (
    <TableFloor
      key={`${floor.userId}:${current._id}`}
      floor={floor}
      section={current}
      openTable={openTable}
      saveLayout={saveLayout}
      saveLayoutDraft={saveLayoutDraft}
    />
  );
}
