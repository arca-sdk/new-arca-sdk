import type { CSSProperties } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery, useConvexMutation } from "@convex-dev/react-query";
import { useConvexAuth } from "convex/react";
import { QueryPending } from "@arca-sdk/reports/components/query-error";
import { documentData } from "@arca-sdk/ui/lib/document-data";
import { api } from "../../convex/_generated/api";
import { SectionAction } from "#/components/section-action";
import { TableFloor } from "#/components/table-floor";
import { placementProps } from "#/components/table-tile";
import { COLUMNS } from "#/lib/table-grid";
import { previewSection } from "#/server/floor";

export const Route = createFileRoute("/_authed/")({
  validateSearch: (search): { section?: string } =>
    typeof search.section === "string" ? { section: search.section } : {},
  loaderDeps: ({ search }) => ({ section: search.section }),
  loader: async ({ context, deps }) => {
    if (!import.meta.env.SSR) return null;
    const preview = await documentData(() => previewSection(deps.section));
    if (
      !preview ||
      preview.orgId !== context.orgId ||
      preview.userId !== context.userId ||
      preview.role !== context.role
    ) {
      return null;
    }
    return { ...preview, sessionId: context.session.sessionId };
  },
  component: FloorPage,
});

function FloorPage() {
  const { section } = Route.useSearch();
  const { session, role } = Route.useRouteContext();
  const preview = Route.useLoaderData();
  const { isAuthenticated } = useConvexAuth();
  const query = useQuery(
    convexQuery(api.tables.listFloor, isAuthenticated ? {} : "skip"),
  );
  const floor = query.data;
  const openTable = useConvexMutation(api.orders.openTable);
  const saveLayoutDraft = useConvexMutation(api.tables.saveLayoutDraft);
  const saveLayout = useConvexMutation(api.tables.saveLayout);

  if (!floor) {
    if (
      !query.isError &&
      preview &&
      preview.sessionId === session.sessionId &&
      preview.orgId === session.orgId &&
      preview.userId === session.userId &&
      preview.role === role
    ) {
      return <FloorPreview section={preview} />;
    }
    return (
      <QueryPending
        queries={[query]}
        loading="Cargando salón…"
        message="No se pudo cargar el salón."
      />
    );
  }

  const current =
    floor.sections.find((s) => s._id === section) ?? floor.sections[0];
  if (!current) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        <p>Todavía no hay secciones ni mesas.</p>
        {floor.role === "cashier" ? (
          <SectionAction floor={floor} />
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

/** Show where people are seated without mounting links or editing controls. */
function FloorPreview({
  section,
}: {
  section: NonNullable<Awaited<ReturnType<typeof previewSection>>>;
}) {
  return (
    <section
      className="table-floor"
      aria-label="Mesas"
      aria-busy="true"
      style={{ "--grid-columns": COLUMNS } as CSSProperties}
    >
      <div className="floor-header">{section.name}</div>
      <div className="floor-counts" role="status">Actualizando las mesas…</div>
      <div className="floor-grid" inert>
        {section.tables.map((table) => (
          <div
            key={table.number}
            className="floor-tile"
            data-state={table.state}
            {...placementProps(table)}
          >
            <strong data-digits={String(table.number).length}>{table.number}</strong>
            {table.state === "occupied" && <span>Ocupada</span>}
            {table.state === "bill_requested" && <span>Cuenta</span>}
          </div>
        ))}
      </div>
    </section>
  );
}
