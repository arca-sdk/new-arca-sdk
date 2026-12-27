import { defineTestApp } from "convex-test";
import { beforeEach, expect, it, vi } from "vitest";
import type { PendingEnrollment } from "@arca-sdk/portal";
import type { HostedCommand } from "@arca-sdk/portal/bridge";
import type { UserSession } from "./auth";
import * as config from "../../convex/config";
import schema from "../../convex/schema";
import { hostedArcaResponse, runEnrollment } from "./hosted-arca";
import { decrypt, encrypt } from "./crypto";

const { api, createTest } = defineTestApp({ schema }).defineModules({ config });
const connect = vi.hoisted(() => vi.fn());
vi.mock("@arca-sdk/portal/hosted", () => ({ connectHosted: connect }));
vi.mock("#/env", () => ({
  env: { CONFIG_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString("base64") },
}));
vi.mock("@clerk/tanstack-react-start/server", () => ({
  auth: async () => ({
    orgId: "shop",
    userId: "owner",
    orgRole: role,
    sessionClaims: { exp: expiry },
    getToken: renew,
  }),
}));
vi.mock("./auth", () => ({ requireSession: async () => session() }));
vi.mock("./convex", () => ({ createConvexClient: () => session().convex }));

const request: HostedCommand = {
  action: "connect",
  environment: "homologacion",
  cuit: "20123456786",
  password: "synthetic-secret",
  padron: true,
  consent: true,
};
const recover: HostedCommand = { environment: "homologacion", action: "recover" };
const sample: PendingEnrollment = {
  status: "incomplete",
  alias: "arca123456abcdef",
  cuit: request.cuit,
  padron: true,
  request: { privateKeyPem: "test-only-key", csrPem: "test-only-csr" },
};
const complete = {
  ...sample,
  status: "connected" as const,
  request: { ...sample.request, certificatePem: "test-only-certificate" },
};
let db: ReturnType<typeof createTest>;
let role: string;
let expiry: number;
const renew = vi.fn(async () => "fresh-session");
function session(userId = "owner", orgId = "shop"): UserSession {
  const convex = db.withIdentity({ subject: userId, org_id: orgId, org_role: role });
  return { userId, orgId, convex: convex as unknown as UserSession["convex"] };
}
const execute = (command: HostedCommand, caller = session()) =>
  runEnrollment(caller, command, new AbortController().signal);
function post(body: unknown, origin = "https://pos.sur.uno") {
  return hostedArcaResponse(
    new Request("https://pos.sur.uno/api/arca/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json", origin },
      body: JSON.stringify(body),
    }),
  );
}
beforeEach(() => {
  db = createTest();
  role = "org:admin";
  expiry = Date.now() / 1000 + 60;
  renew.mockClear();
  connect.mockReset();
});

it("refreshes an expiring session for the checkpoint without a second ARCA login", async () => {
  expiry = Date.now() / 1000 + 1;
  connect.mockImplementationOnce(async (_, options) => {
    await options.checkpoint(sample);
    return complete;
  });
  expect(await (await post(request)).json()).toEqual(complete);
  expect(renew).toHaveBeenCalledOnce();
  expect(connect).toHaveBeenCalledOnce();
});

it("rejects cross-site requests, members, bad CUITs and missing approval before opening a browser", async () => {
  expect((await post(request, "https://other.example")).status).toBe(403);
  expect((await post({ ...request, consent: false })).status).toBe(400);
  expect((await post({ ...request, url: "https://other.example" })).status).toBe(400);
  expect(await (await post({ ...request, cuit: "20123456780" })).json()).toMatchObject({
    status: "error",
  });
  role = "org:member";
  expect((await post(request)).status).toBe(403);
  await expect(execute(request)).rejects.toThrow("administrador");
  expect(connect).not.toHaveBeenCalled();
});

it("recovers the encrypted draft only for its administrator without a new login or a second issuance", async () => {
  connect.mockImplementationOnce(async (_, options) => {
    await options.checkpoint(sample);
    return complete;
  });
  const response = await post(request);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual(complete);
  const rows = await db.run(async (ctx) => [
    await ctx.db.query("arcaEnrollments").collect(),
    await ctx.db.query("arcaEnrollmentLimits").collect(),
  ]);
  expect(JSON.stringify(rows)).not.toMatch(/synthetic-secret|test-only|20123456786/);
  expect(await execute(request)).toMatchObject({ status: "error" });
  expect(await execute(recover, session("other"))).toMatchObject({ status: "error" });
  expect(await execute(recover, session("owner", "other"))).toMatchObject({ status: "error" });
  expect(await execute({ ...recover, environment: "production" })).toMatchObject({
    status: "error",
  });
  expect(await execute(recover)).toEqual(complete);
  expect(connect).toHaveBeenCalledOnce();
  const admin = session().convex;
  expect(await admin.query(api.config.getSettings, {})).toEqual({ configured: false });
  await admin.mutation(api.config.saveConfig, {
    environment: request.environment,
    cuit: Number(request.cuit),
    enrollmentAlias: complete.alias,
    issuerIvaCondition: "monotributo",
    pointOfSale: 1,
    certificatePem: encrypt(complete.request.certificatePem),
    privateKeyPem: encrypt(sample.request.privateKeyPem),
  });
  expect(await execute(recover)).toMatchObject({ status: "error" });
  const stored = await admin.query(api.config.getCredentials, {});
  expect(decrypt(stored!.privateKeyPem)).toBe(sample.request.privateKeyPem);
});

it("never treats copied saved credentials as an enrollment response", async () => {
  connect.mockResolvedValueOnce(complete);
  await execute(request);
  await db.run(async (ctx) => {
    const row = await ctx.db.query("arcaEnrollments").unique();
    await ctx.db.patch(row!._id, { draft: encrypt(JSON.stringify(complete)) });
  });
  const response = await post(recover);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("test-only");
});

it("serializes one business while another can connect independently", async () => {
  let markStarted!: () => void;
  let resolve!: (draft: PendingEnrollment) => void;
  const started = new Promise<void>((done) => {
    markStarted = done;
  });
  const finish = new Promise<PendingEnrollment>((done) => {
    resolve = done;
  });
  connect
    .mockImplementationOnce(async () => {
      markStarted();
      return finish;
    })
    .mockResolvedValueOnce(complete);
  const first = execute(request);
  await started;
  try {
    expect(await execute(request)).toMatchObject({ status: "error" });
    expect(await execute(request, session("owner2", "shop2"))).toEqual(complete);
    expect(connect).toHaveBeenCalledTimes(2);
  } finally {
    resolve(complete);
  }
  expect(await first).toEqual(complete);
});

it("keeps the original key after a lost response, redacts errors and supports explicit discard", async () => {
  connect.mockImplementationOnce(async (_, options) => {
    await options.checkpoint(sample);
    throw new Error(request.password);
  });
  const response = await post(request);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(request.password);
  expect(await execute(recover)).toMatchObject(sample);
  await execute({ action: "discard", environment: request.environment, alias: sample.alias });
  expect(await execute(recover)).toMatchObject({ status: "error" });
});

it("bounds attempts per CUIT even across administrators and businesses", async () => {
  connect.mockResolvedValue({ status: "error", message: "Login failed" });
  for (let i = 0; i < 5; i++) {
    await execute(request, session("owner" + i, "shop" + i));
  }
  expect(connect).toHaveBeenCalledTimes(4);
});

it("stops recovery after 24 hours and releases old attempt limits", async () => {
  vi.useFakeTimers();
  try {
    connect.mockResolvedValue(complete);
    await execute(request);
    expect(await execute(recover)).toEqual(complete);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000 + 1);
    await db.finishInProgressScheduledFunctions();
    expect(await execute(recover)).toMatchObject({ status: "error" });
    expect(await db.run((ctx) => ctx.db.query("arcaEnrollments").collect())).toEqual([]);
    expect(await db.run((ctx) => ctx.db.query("arcaEnrollmentLimits").collect())).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
