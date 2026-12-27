import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PosHeader } from "./pos-header";
import { RegisterHeader } from "./register-header";

const session = vi.hoisted(() => ({ isAdmin: false, path: "/" }));

vi.mock("@clerk/tanstack-react-start", () => ({ useClerk: () => ({}) }));
vi.mock("./environment-badge.tsx", () => ({ EnvironmentBadge: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: () => session,
  useMatches: () => session.path,
  Link: ({ to, children }: { to: string; children: ReactNode }) =>
    createElement("a", { href: to }, children),
}));

// Render the popup inline so its links are present in the server markup.
vi.mock("@arca-sdk/ui/components/dropdown-menu", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@arca-sdk/ui/components/dropdown-menu")>()),
  DropdownMenuContent: "section",
}));

function linksIn(header: string, tag: "section" | "nav") {
  const content = header.match(new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, "s"))?.[1];
  return Array.from((content ?? "").matchAll(/href="([^"]+)"/g), ([, href]) => href);
}

it.each([false, true])("keeps Caja and the back-office tabs in sync (admin: %s)", (isAdmin) => {
  session.isAdmin = isAdmin;
  session.path = "/";
  const caja = renderToStaticMarkup(createElement(RegisterHeader, {}));
  expect(caja).not.toContain("<nav");

  session.path = "/catalog";
  const admin = renderToStaticMarkup(createElement(PosHeader, null, null));
  const tabs = linksIn(admin, "nav");
  expect(tabs).toEqual([
    "/",
    "/history",
    "/reports",
    "/catalog",
    "/promotions",
    "/labels",
    "/online-store",
    "/settings",
    "/billing",
    ...(isAdmin ? ["/members/$"] : []),
  ]);
  for (const header of [caja, admin]) {
    expect(linksIn(header, "section")).toEqual(tabs);
  }
});
