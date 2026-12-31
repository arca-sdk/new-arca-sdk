import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { canPay, type StoreOrderState } from "../../lib/store-payments";
import { Route } from "../../routes/store.$slug_.order.$orderId";

// Exercise the real receipt and controls with a live query result. No
// router, payment provider or browser storage is needed for these checks.
let state: StoreOrderState;
let pickedUp = false;
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: object) => ({
    options,
    useParams: () => ({ slug: "shop", orderId: "order" }),
    useSearch: () => ({ token: "private" }),
    useLoaderData: () => null,
  }),
  useHydrated: () => true,
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({
    data: {
      _id: "order",
      buyerName: "Ana Pérez",
      createdAt: 1_700_000_000_000,
      expiresAt: 1_700_001_800_000,
      canPay: canPay(state),
      hasCheckout: true,
      state,
      pickedUp,
      totalCents: 1250,
      items: [{ quantity: 1, name: "Café", totalCents: 1250 }],
      store: { name: "Tienda", slug: "shop", checkoutNote: "Retirá en el mostrador" },
    },
  }),
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: vi.fn(),
  useConvexAction: () => vi.fn(),
}));
vi.mock("@arca-sdk/telemetry/posthog", () => ({ track: vi.fn() }));
vi.mock("@arca-sdk/reports/components/query-error", () => ({ QueryError: () => null }));

function receipt(next: StoreOrderState, collected = false) {
  state = next;
  pickedUp = collected;
  return renderToStaticMarkup(createElement(Route.options.component!));
}

it.each([
  ["refunded", "Te devolvimos el pago"],
  ["charged_back", "contracargo"],
  ["refunding", "Devolución en curso"],
  ["review", "Estamos revisando tu pago"],
  ["processing", "Tu pago está en proceso"],
  ["cancelled", "Pedido cancelado"],
  ["expired", "Venció la reserva"],
] as const)("never invites another charge or pickup for %s", (status, notice) => {
  const html = receipt(status);
  expect(html).toContain(notice);
  expect(html).not.toMatch(
    /Pagar con Mercado Pago|Reintentar el pago|Tu pago fue aprobado|Retirá en el mostrador/,
  );
});

it("offers checkout only before payment and allows retry after rejection", () => {
  expect(receipt("unpaid")).toContain("Pagar con Mercado Pago");
  expect(receipt("rejected")).toContain("Reintentar el pago");
});

it("only shows the pickup instructions while a paid order is awaiting pickup", () => {
  const html = receipt("paid");
  expect(html).toContain("Tu pago fue aprobado");
  expect(html).toContain("Retirá en el mostrador");
  expect(html).not.toContain("Pagar con Mercado Pago");
  expect(receipt("paid", true)).toContain("Pedido entregado");
  expect(receipt("paid", true)).not.toContain("Retirá en el mostrador");
  expect(receipt("refunded", true)).toContain("Te devolvimos el pago");
});
