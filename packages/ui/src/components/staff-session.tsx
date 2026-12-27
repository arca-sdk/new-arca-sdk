import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Button } from "./button.tsx";
import {
  mountSession,
  sessionStatus,
  type ClerkState,
  type ConvexState,
  type RouteSession,
} from "../lib/route-session.ts";

/** Keep pending token refreshes separate from a rejected or changed session. */
export function StaffSession({
  client,
  expected,
  clerk,
  convex,
  children,
}: {
  client: object;
  expected: RouteSession;
  clerk: ClerkState;
  convex: ConvexState;
  children: ReactNode;
}) {
  const status = sessionStatus(client, expected, clerk, convex);
  useLayoutEffect(
    () => mountSession(client, expected, status),
    [client, expected, status],
  );
  if (status === "changed" || status === "rejected") {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-sm">
        {status === "changed"
          ? "La sesión cambió. Volvé a cargar la página para continuar."
          : "No se pudo conectar la sesión. Volvé a intentarlo."}
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
          Reintentar
        </Button>
      </div>
    );
  }
  return (
    <>
      {status === "pending" && <PendingSession />}
      {children}
    </>
  );
}

/** Give a slow first connection feedback without replacing a ticket in progress. */
function PendingSession() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 2000);
    return () => clearTimeout(timer);
  }, []);
  return slow ? (
    <p role="status" className="p-4 text-sm text-muted-foreground">
      Conectando la sesión… Revisá tu conexión si la demora continúa.
    </p>
  ) : null;
}
