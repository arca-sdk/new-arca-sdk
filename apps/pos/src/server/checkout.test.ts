import { FakeWsfe } from "@arca-sdk/config/wsfe-fake";
import { ArcaNetworkError } from "@arca-sdk/core";
import { defineTestApp } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as config from "../../convex/config";
import * as invoices from "../../convex/invoices";
import * as products from "../../convex/products";
import * as promotions from "../../convex/promotions";
import * as sales from "../../convex/sales";
import schema from "../../convex/schema";
import * as settings from "../../convex/settings";
import { gs1CheckDigit } from "../lib/barcodes";
import { encrypt } from "./crypto";
import { createInvoice, createSale, invoiceSale, type CartRequestItem } from "./functions";

// Run the real validators, server functions, emission logic and Convex handlers.
// Only the incoming HTTP session, the database transport and WSFE are stand-ins.
vi.mock("@tanstack/react-start", () => ({
  createServerFn() {
    let validator: { parse(input: unknown): unknown } | undefined;
    const builder = {
      validator(schema: typeof validator) {
        validator = schema;
        return builder;
      },
      handler(run: (input: { data: unknown }) => unknown) {
        return ({ data }: { data: unknown }) =>
          run({ data: validator ? validator.parse(data) : data });
      },
    };
    return builder;
  },
}));
vi.mock("#/env", () => ({
  env: { VITE_CONVEX_URL: "http://localhost:3210", CONFIG_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") },
}));
vi.mock("@clerk/tanstack-react-start/server", () => ({ auth: vi.fn() }));
vi.mock("./auth", () => ({
  requireSession: async () => ({
    userId: "cashier",
    orgId: "shop",
    convex: {
      query(fn: FunctionReference<"query">, args: Record<string, unknown>) {
        calls.push(getFunctionName(fn));
        return register.query(fn, args);
      },
      mutation(fn: FunctionReference<"mutation">, args: Record<string, unknown>) {
        calls.push(getFunctionName(fn));
        if (failRecord && getFunctionName(fn) === "invoices:recordInvoice") {
          return Promise.reject(new Error("Record failed"));
        }
        return register.mutation(fn, args);
      },
    },
  }),
}));
vi.mock("@arca-sdk/core", async (original) => ({
  ...(await original<typeof import("@arca-sdk/core")>()),
  createArcaClientPool: () => ({
    arca: () => ({ wsfe: arca.client }),
    prepareWsfe(hint: string) {
      calls.push(`prepare:${hint}`);
      return {
        arca(_owner: string, config: { environment: string }) {
          calls.push(`issuer:${config.environment}`);
          return { wsfe: arca.client };
        },
        discard() { calls.push("discard"); },
      };
    },
  }),
}));

const { api, createTest } = defineTestApp({ schema }).defineModules({
  config, invoices, products, promotions, sales, settings,
});
const calls: string[] = [];
const milk = { barcode: "1234", name: "Leche", unitPriceCents: 1500, costPriceCents: 700, stockQuantity: 10 };
const custom = { kind: "custom" as const, name: "Manual", unitPriceCents: 500, quantity: 1 };
const item = (barcode: string, quantity = 1) => ({ kind: "product" as const, barcode, quantity });
const operationId = "a8cb3598-7973-463d-9121-151ad78f39b1";
const operation = { operationId, utcOffsetMinutes: -180 };
const invoice = (items: CartRequestItem[]) =>
  createInvoice({ data: { ...operation, invoiceClass: "C", items } });

let db: ReturnType<typeof createTest>;
let register: ReturnType<typeof db.withIdentity>;
let arca: FakeWsfe;
let failRecord: boolean;

beforeEach(async () => {
  db = createTest();
  failRecord = false;
  register = db.withIdentity({ subject: "cashier", org_id: "shop", org_role: "org:admin" });
  arca = new FakeWsfe((operation) => new ArcaNetworkError("Offline", { operation }));
  const { FECompUltimoAutorizado, FECAESolicitar } = arca.client;
  arca.client.FECompUltimoAutorizado = (args) => {
    calls.push("FECompUltimoAutorizado");
    return FECompUltimoAutorizado(args);
  };
  arca.client.FECAESolicitar = (args) => {
    calls.push("FECAESolicitar");
    return FECAESolicitar(args);
  };
  calls.length = 0;
  await register.mutation(api.config.saveConfig, {
    environment: "homologacion",
    pointOfSale: 1,
    cuit: 20123456786,
    issuerIvaCondition: "monotributo",
    certificatePem: encrypt("test-certificate"),
    privateKeyPem: encrypt("test-private-key"),
  });
});

afterEach(() => vi.restoreAllMocks());

it("starts TLS before claiming, uses the actual issuer and cleans up on replay and failure", async () => {
  const data = {
    ...operation, invoiceClass: "C" as const, items: [custom], environmentHint: "production" as const,
  };
  const result = await createInvoice({ data });
  expect(calls).toEqual([
    "prepare:production", "sales:claimCart", "issuer:homologacion",
    "FECompUltimoAutorizado", "invoices:noteOperationAttempt", "FECAESolicitar",
    "invoices:recordInvoice", "discard",
  ]);
  calls.length = 0;
  expect(await createInvoice({ data })).toEqual(result);
  expect(calls).toEqual(["prepare:production", "sales:claimCart", "discard"]);

  calls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(createInvoice({
    data: { ...data, operationId: crypto.randomUUID(), items: [item("9999")] },
  })).rejects.toThrow("catálogo");
  expect(calls).toEqual(["prepare:production", "sales:claimCart", "invoices:releaseOperation", "discard"]);
  expect(arca.solicitudes).toBe(1);
});

it("prices an invoice in its claim, persists the attempt before WSFE and replays without repricing", async () => {
  const promotionId = await register.mutation(api.promotions.upsertPromotion, {
    name: "Oferta", discount: { kind: "percent", percent: 10 },
  });
  const id = await register.mutation(api.products.upsertProduct, { ...milk, promotionId });
  const items = [item("1234", 2), custom];
  const result = await invoice(items);
  expect(result).toMatchObject({ status: "approved", totalCents: 3200, discountCents: 300 });
  expect(result).not.toHaveProperty("credentials");
  expect(calls).toEqual([
    "sales:claimCart",
    "FECompUltimoAutorizado",
    "invoices:noteOperationAttempt",
    "FECAESolicitar",
    "invoices:recordInvoice",
  ]);
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 8 });
  expect(await db.run((ctx) => ctx.db.query("dailyTotals").unique())).toMatchObject({
    revenueCents: 3200, invoicedCents: 3200, tickets: 1, costCents: 1400,
  });
  await register.mutation(api.products.removeProduct, { id });
  calls.length = 0;
  expect(await invoice(items)).toEqual(result);
  expect(calls).toEqual(["sales:claimCart"]);
  expect(arca.solicitudes).toBe(1);
});

it("uses one catalog query for a ticket and skips it for a manual ticket", async () => {
  await register.mutation(api.products.upsertProduct, milk);
  const ticket = await createSale({
    data: { ...operation, items: [item("0000000001234"), custom], globalDiscountPercent: 10 },
  });
  expect(ticket.totalCents).toBe(1800);
  expect(calls).toEqual(["products:cartPricing", "sales:recordSale"]);
  calls.length = 0;
  await createSale({ data: { ...operation, operationId: crypto.randomUUID(), items: [custom] } });
  expect(calls).toEqual(["sales:recordSale"]);
});

it("preserves literal priority and counts different labels of one product once per rollup", async () => {
  const label = (body: string) => body + gs1CheckDigit(body);
  const literal = label("270123010000");
  await register.mutation(api.settings.saveScaleTemplates, {
    templates: [{ template: "27PPPPCCCCC0", amountDecimals: 0, quantityDecimals: 3 }],
  });
  const id = await register.mutation(api.products.upsertProduct, {
    ...milk, barcode: "270123", name: "Nuez", unitPriceCents: 10000, costPriceCents: 5000,
  });
  await register.mutation(api.products.upsertProduct, { ...milk, barcode: literal });
  const result = await invoice([
    item(label("270123002500")), item(label("270123005000"), 2), item(literal),
  ]);
  expect(result).toMatchObject({ status: "approved", totalCents: 14000 });
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 7 });
  const movements = await db.run((ctx) => ctx.db.query("stockMovements").collect());
  expect(movements.filter((m) => m.productId === id && m.reason === "sale").map((m) => m.delta))
    .toEqual([-1, -2]);
  const rows = await db.run((ctx) => ctx.db.query("productSales").collect());
  const nuts = rows.filter((row) => row.key === "270123");
  expect(nuts).toHaveLength(2);
  for (const row of nuts) {
    expect(row).toMatchObject({ units: 3, tickets: 1, revenueCents: 12500, costCents: 6250 });
  }
});

it("reconciles a lost CAE using the saved ticket even after the product was deleted", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const id = await register.mutation(api.products.upsertProduct, milk);
  arca.loseNextAnswer = true;
  expect(await invoice([item("1234")])).toMatchObject({ status: "pending" });
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 9 });
  await register.mutation(api.products.removeProduct, { id });
  arca.down = false;
  expect(await invoice([custom])).toMatchObject({ status: "approved", totalCents: 1500 });
  expect(arca.solicitudes).toBe(1);
  expect(await db.run((ctx) => ctx.db.query("dailyTotals").unique())).toMatchObject({
    tickets: 1, salesCents: 0, invoicedCents: 1500, costCents: 700,
  });
});

it("frees the claim on a missing product, and refuses a second live claim before contacting WSFE", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(invoice([item("unknown")])).rejects.toThrow("ya no está en el catálogo");
  expect(await db.run((ctx) => ctx.db.query("invoiceOperations").unique())).toBeNull();
  await register.mutation(api.sales.claimCart, { operationId, codes: [] });
  await expect(invoice([custom])).rejects.toThrow("emisión en curso");
  expect(calls).toEqual(["sales:claimCart", "invoices:releaseOperation", "sales:claimCart"]);
});

it("keeps both credentials and prices scoped to the authenticated business", async () => {
  await register.mutation(api.products.upsertProduct, milk);
  const other = db.withIdentity({ org_id: "different-shop" });
  const args = { operationId, codes: ["1234"] };
  await expect(db.mutation(api.sales.claimCart, args)).rejects.toThrow("No autenticado");
  await expect(other.mutation(api.sales.claimCart, args)).resolves.toMatchObject({
    state: "claimed", checkout: { credentials: null, cart: { kind: "new", pricing: { catalog: [] } } },
  });
  await expect(invoice([item("1234")])).resolves.toMatchObject({ status: "approved" });
});

it("does not submit a CAE request when saving the attempt fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.run((ctx) => ctx.db.insert("subscriptions", {
    orgId: "shop", status: "trialing", trialEndsAt: 0,
  }));
  await expect(invoice([custom])).rejects.toThrow("suscripción");
  expect(arca.solicitudes).toBe(0);
  expect(await db.run((ctx) => ctx.db.query("invoiceOperations").unique())).toBeNull();
});

it("withholds the printable result on a failed commit and recovers the CAE on takeover", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const id = await register.mutation(api.products.upsertProduct, milk);
  failRecord = true;
  await expect(invoice([item("1234")])).rejects.toThrow("Record failed");
  expect(arca.solicitudes).toBe(1);
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 10 });
  const claim = await db.run((ctx) => ctx.db.query("invoiceOperations").unique());
  expect(claim).toMatchObject({ status: "pending", attempt: { voucherNumber: 1 } });
  failRecord = false;
  await db.run((ctx) => ctx.db.patch(claim!._id, { claimedAt: 0 }));
  await expect(invoice([item("1234")])).resolves.toMatchObject({
    status: "approved", voucherNumber: 1,
  });
  expect(arca.solicitudes).toBe(1);
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 9 });
});

it("retries a rejection with fresh prices and consumes stock only on approval", async () => {
  const id = await register.mutation(api.products.upsertProduct, milk);
  arca.rejectNext = { Code: 10015, Msg: "Rechazada" };
  expect(await invoice([item("1234")])).toMatchObject({ status: "rejected" });
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 10 });
  await register.mutation(api.products.upsertProduct, { ...milk, productId: id, unitPriceCents: 1700 });
  expect(await invoice([item("1234")])).toMatchObject({ status: "approved", totalCents: 1700 });
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 9 });
  expect(await db.run((ctx) => ctx.db.query("dailyTotals").unique())).toMatchObject({
    revenueCents: 1700, tickets: 1,
  });
});

it("keeps the original stock movement and costs when invoicing a ticket later", async () => {
  const id = await register.mutation(api.products.upsertProduct, milk);
  await createSale({ data: { ...operation, items: [item("1234")] } });
  const sale = await db.run((ctx) => ctx.db.query("sales").unique());
  const result = await invoiceSale({
    data: { saleId: sale!._id, invoiceClass: "C", utcOffsetMinutes: -180 },
  });
  expect(result).toMatchObject({ status: "approved", totalCents: 1500 });
  expect(await db.run((ctx) => ctx.db.get(id))).toMatchObject({ stockQuantity: 9 });
  expect(await db.run((ctx) => ctx.db.query("dailyTotals").unique())).toMatchObject({
    revenueCents: 1500, invoicedCents: 1500, salesCents: 0, tickets: 1, costCents: 700,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(invoice([item("1234")])).rejects.toThrow("ya fue facturada");
  expect(arca.solicitudes).toBe(1);
});
