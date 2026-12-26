import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Route } from "./routes/_authed.index";
import { settingsQueryOptions } from "./lib/queries";
import type { SettingsView } from "./server/functions";

vi.mock("./server/functions", () => ({}));
vi.mock("./components/register-header.tsx", () => ({
  RegisterHeader: () => null,
}));
vi.mock("@tanstack/react-router", () => ({
  useMatch: () => ({ userId: "user", sessionId: "first" }),
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({ orgId: "shop", isAdmin: true }),
  }),
  Link: "a",
}));
vi.mock("convex/react", () => ({
  Authenticated: ({ children }: { children: ReactNode }) => children,
  useConvex: () => ({}),
  useConvexAuth: () => ({ isAuthenticated: true }),
}));

function renderHome(settings: SettingsView) {
  const client = new QueryClient({
    defaultOptions: { queries: { queryFn: async () => [] } },
  });
  client.setQueryData(
    settingsQueryOptions({ userId: "user", sessionId: "first" }).queryKey,
    settings,
  );
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(Route.options.component!),
    ),
  );
}

it("opens the register for ticket sales before ARCA setup", () => {
  const html = renderHome({ configured: false });
  expect(html).toContain("Ticket e imprimir");
  expect(html).toContain("Ítem manual");
  expect(html).toContain("configurá ARCA");
  expect(html).not.toContain("Facturar");
});

it("lists the register actions in function key order", () => {
  const html = renderHome({ configured: false });
  const keys = Array.from(html.matchAll(/>(F\d+)<\/kbd>/g), ([, key]) => key);
  expect(keys).toEqual(["F2", "F3", "F4", "F8"]);
});

it("keeps both actions after ARCA setup", () => {
  const html = renderHome({
    configured: true,
    cuit: 20_123_456_786,
    environment: "homologacion",
    pointOfSale: 1,
    issuerIvaCondition: "monotributo",
    facturaALeyenda: false,
    hasCertificate: true,
    hasPrivateKey: true,
  });
  expect(html).toContain("Facturar e imprimir");
  expect(html).toContain("Ticket e imprimir");
});
