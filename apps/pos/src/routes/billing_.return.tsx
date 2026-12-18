import { createFileRoute } from "@tanstack/react-router";

/**
 * Where Rebill sends the browser after the checkout. Public on purpose: in
 * the desktop app the checkout runs in the system browser, which has no POS
 * session, and sending it to /sign-in would read as "the payment failed".
 * It confirms nothing (the outcome is not in the URL to be trusted): the
 * POS learns about the payment from Rebill's notification.
 */
export const Route = createFileRoute("/billing_/return")({
  component: BillingReturnPage,
});

function BillingReturnPage() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 px-4 text-center">
      <h1 className="text-xl font-semibold tracking-tight">Listo, ya podés volver a la caja</h1>
      <p className="text-sm text-muted-foreground">
        Si el pago se aprobó, la caja se actualiza sola en unos segundos.
        Podés cerrar esta pestaña.
      </p>
    </div>
  );
}
