import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { AuthLoading, Authenticated } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Badge } from "@arca-sdk/ui/components/badge";
import { Card, CardContent } from "@arca-sdk/ui/components/card";
import { QueryError, QueryLoading } from "@arca-sdk/ui/components/query-state";
import { formatCents } from "@arca-sdk/core/format";
import { formatTime } from "#/lib/format";

export const Route = createFileRoute("/_authed/")({ component: FloorPage });

/**
 * The floor: every section with its tables, color-coded by state. This is the
 * page both roles live on — waiters open tables and load comandas from here,
 * the cashier additionally settles them. One reactive Convex query keeps every
 * device in the restaurant in sync.
 */
function FloorPage() {
  return (
    <>
      <AuthLoading>
        <QueryLoading label="Conectando…" />
      </AuthLoading>
      <Authenticated>
        <Floor />
      </Authenticated>
    </>
  );
}

const stateStyles = {
  available: {
    label: "Libre",
    card: "border-emerald-500/40 hover:border-emerald-500",
    badge:
      "bg-emerald-600/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400",
  },
  occupied: {
    label: "Ocupada",
    card: "border-rose-500/40 hover:border-rose-500",
    badge:
      "bg-rose-600/15 text-rose-600 dark:bg-rose-400/15 dark:text-rose-400",
  },
  bill_requested: {
    label: "Cuenta pedida",
    card: "border-amber-500/50 hover:border-amber-500",
    badge:
      "bg-amber-500/15 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400",
  },
} as const;

function Floor() {
  const {
    data: floor,
    error,
    refetch,
  } = useQuery(convexQuery(api.tables.listFloor, {}));

  // A failed background refetch keeps the cached data; only a load with
  // nothing to show is an error state, so typed form state survives.
  if (error && !floor) {
    return <QueryError error={error} onRetry={() => void refetch()} />;
  }
  if (!floor) {
    return <QueryLoading label="Cargando salón…" />;
  }

  if (floor.sections.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        Todavía no hay secciones ni mesas.{" "}
        {floor.role === "cashier" ? (
          <>
            Armá el salón desde{" "}
            <Link to="/manage" className="font-medium text-foreground underline">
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
    <div className="flex flex-col gap-8">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        {(
          Object.entries(stateStyles) as [
            keyof typeof stateStyles,
            (typeof stateStyles)[keyof typeof stateStyles],
          ][]
        ).map(([state, style]) => (
          <span key={state} className="flex items-center gap-1.5">
            <Badge className={style.badge}>{style.label}</Badge>
          </span>
        ))}
      </div>

      {floor.sections.map((section) => (
        <section key={section._id}>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {section.name}
          </h2>
          {section.tables.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Sin mesas en esta sección.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {section.tables.map((table) => {
                const style = stateStyles[table.state];
                return (
                  <Link
                    key={table._id}
                    to="/table/$tableId"
                    params={{ tableId: table._id }}
                  >
                    <Card
                      className={`h-full cursor-pointer transition-colors ${style.card}`}
                    >
                      <CardContent className="flex h-full flex-col gap-2 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-2xl font-semibold tabular-nums">
                            {table.number}
                          </span>
                          <Badge className={style.badge}>{style.label}</Badge>
                        </div>
                        {table.summary ? (
                          <div className="mt-auto text-xs text-muted-foreground">
                            <p>
                              {table.summary.itemsCount}{" "}
                              {table.summary.itemsCount === 1
                                ? "ítem"
                                : "ítems"}{" "}
                              · {formatCents(table.summary.totalCents)}
                            </p>
                            <p>
                              Abierta {formatTime(table.summary.openedAt)}
                              {table.summary.billRequestedAt
                                ? ` · cuenta ${formatTime(table.summary.billRequestedAt)}`
                                : ""}
                            </p>
                          </div>
                        ) : (
                          <p className="mt-auto text-xs text-muted-foreground">
                            Tocá para abrir la mesa.
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
