import { notFound, redirect } from "@tanstack/react-router";
import { defaultSerovalPlugins, makeSerovalPlugin } from "@tanstack/router-core/ssr/client";
import { ConvexError } from "convex/values";
import { fromCrossJSON, toCrossJSONAsync } from "seroval";
import { afterEach, expect, it, vi } from "vitest";
import {
  connectSentry,
  holdEarlyErrors,
  reportUnexpected,
  sentryOptions,
  UserFacingError,
  userFacingErrorAdapter,
} from "./monitoring";

const options = sentryOptions("web");
afterEach(() => {
  vi.unstubAllGlobals();
  connectSentry();
});

it("ignores navigation, expected answers and connection timeouts", () => {
  for (const error of [
    notFound(),
    redirect({ to: "/" }),
    new ConvexError("Sold out"),
    new UserFacingError("Sold out"),
    new DOMException("Offline", "TimeoutError"),
    Object.assign(new Error("Offline"), { name: "UnconfirmedRequestError" }),
  ]) {
    expect(options.beforeSend({ type: undefined }, { originalException: error })).toBeNull();
  }
});

it("preserves expected errors across Start's server function transport", async () => {
  const plugins = [makeSerovalPlugin(userFacingErrorAdapter), ...defaultSerovalPlugins];
  const expected = new UserFacingError("Sold out", { cause: new Error("private") });
  const payload = await toCrossJSONAsync([expected, new Error("Sold out")], { plugins });
  const wire = JSON.stringify(payload);
  expect(wire).not.toContain("private");
  const [rejection, failure] = fromCrossJSON<Error[]>(JSON.parse(wire), { plugins });
  expect(rejection).toBeInstanceOf(UserFacingError);
  expect(rejection.message).toBe("Sold out");
  const send = vi.fn(() => "id");
  connectSentry(send);
  reportUnexpected(rejection);
  reportUnexpected(failure);
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(failure, undefined);
});

it("keeps debugging IDs while removing request, customer and credential data", () => {
  const id = "12345678-1234-1234-1234-123456789123";
  const event = options.beforeSend(
    {
      type: undefined,
      event_id: id,
      request: { url: "https://pos.example/order/secret?token=private" },
      user: { email: "private@example.com" },
      extra: { response: "private" },
      contexts: { other: { token: "private" } },
      exception: {
        values: [
          {
            value:
              "Failure /store/secret/order/secret?token=private 20-11111111-1 private@example.com Bearer secret access_token=private",
          },
        ],
      },
    },
    { originalException: new Error("Failure") },
  );
  expect(event?.event_id).toBe(id);
  expect(event?.exception?.values?.[0]?.value).toContain("Failure");
  expect(JSON.stringify(event)).not.toMatch(/secret|private|11111111/);
  expect(options.beforeBreadcrumb({ category: "console" })).toBeNull();
  expect(options.beforeBreadcrumb({ category: "ui.click" })).toBeNull();
});

it("queues early errors, then removes its listeners once Sentry takes over", () => {
  vi.stubGlobal("window", new EventTarget());
  const connect = holdEarlyErrors();
  const send = vi.fn(() => "id");
  const failure = new Error("Failed to render");
  window.dispatchEvent(Object.assign(new Event("error"), { error: failure }));
  reportUnexpected(new ConvexError("Expected"));
  expect(send).not.toHaveBeenCalled();
  connect(send);
  expect(send).toHaveBeenCalledWith(failure, undefined);
  window.dispatchEvent(Object.assign(new Event("error"), { error: failure }));
  expect(send).toHaveBeenCalledOnce();
  reportUnexpected(failure, "at Page");
  expect(send).toHaveBeenLastCalledWith(failure, {
    contexts: { react: { componentStack: "at Page" } },
  });
});
