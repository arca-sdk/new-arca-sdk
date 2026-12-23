import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SubscriptionBanner } from "./components/subscription-banner";
import { subscriptionAccess } from "./lib/subscription";
import { Route } from "./routes/_authed._admin.billing";

vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ orgId: "shop" }),
}));
vi.mock("convex/react", () => ({
  Authenticated: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./lib/use-subscription", () => ({
  useSubscription() {
    const state = { status: "trialing" as const, trialEndsAt: 1, complimentary: true };
    return { data: { isAdmin: true, state }, access: subscriptionAccess(state, 0), now: 0 };
  },
}));

it("shows complimentary access without a trial warning, price or payment actions", () => {
  const html = renderToStaticMarkup(createElement(Route.options.component!));
  expect(html).toContain("Suscripción gratuita");
  expect(html).not.toMatch(/Rebill|por mes|prueba gratis|<button/);
  expect(renderToStaticMarkup(createElement(SubscriptionBanner, {}))).toBe("");
});
