import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Route } from "./routes/_authed.index";
import { settingsQueryOptions } from "./lib/queries";
import type { SettingsView } from "./server/functions";

vi.mock("./server/functions", () => ({}));
vi.mock("@tanstack/react-router", () => ({
  useMatch: () => ({ userId: "user", sessionId: "first" }),
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: "a",
}));
vi.mock("convex/react", () => ({
  Authenticated: ({ children }: { children: ReactNode }) => children,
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

it("makes the ticket the submit action before ARCA setup", () => {
  const html = renderHome({ configured: false });
  expect(html).toContain('id="amount"');
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Ticket sin factura/);
  expect(html).toContain("Últimos comprobantes");
  expect(html).not.toContain("Crear factura");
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
  expect(html).toContain("Crear factura");
  expect(html).toContain("Ticket sin factura");
});
