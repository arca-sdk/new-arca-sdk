import { createFileRoute, redirect } from "@tanstack/react-router";

// Older links from the payment screen point here for invoice retries.
export const Route = createFileRoute("/_authed/manage")({
  beforeLoad: ({ context }) => {
    throw redirect({ to: context.role === "cashier" ? "/history" : "/", replace: true });
  },
});
