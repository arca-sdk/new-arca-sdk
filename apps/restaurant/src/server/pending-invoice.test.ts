/**
 * Cobro de mesa when ARCA does not answer, end to end on the server: the
 * real server functions, the real Convex handlers (on an in-memory
 * deployment, see @arca-sdk/config/convex-fake) and the real emission and
 * reconciliation of @arca-sdk/core, against a scripted WSFE.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import {
  ARCA_ENDPOINTS,
  ArcaAuthError,
  ArcaNetworkError,
  WsfeClient,
  PadronClient,
} from "@arca-sdk/core";
import { createFakeConvex, type FakeConvex } from "@arca-sdk/config/convex-fake";
import { FakeWsfe } from "@arca-sdk/config/wsfe-fake";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import * as config from "../../convex/config";
import * as invoices from "../../convex/invoices";
import * as menu from "../../convex/menu";
import * as orders from "../../convex/orders";
import * as sections from "../../convex/sections";
import * as tables from "../../convex/tables";
import * as tickets from "../../convex/tickets";

const harness = vi.hoisted(() => ({
  convex: undefined as unknown as { client: unknown },
  wsfe: undefined as unknown,
  padron: undefined as unknown,
}));

// Server functions are called as plain functions: the validator still parses
// the input, as it does for a request.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validator: { parse(input: unknown): unknown } | undefined;
    const builder = {
      validator(schema: { parse(input: unknown): unknown }) {
        validator = schema;
        return builder;
      },
      handler(fn: (input: { data: unknown }) => unknown) {
        return (input?: { data?: unknown }) =>
          fn({ data: validator ? validator.parse(input?.data) : input?.data });
      },
    };
    return builder;
  },
}));
vi.mock("./auth", () => ({
  requireCashierSession: async () => ({
    userId: "user_1",
    orgId: "org_1",
    role: "cashier",
    convex: harness.convex.client,
  }),
}));
vi.mock("./convex", () => ({
  callConvex: (client: unknown, run: (client: unknown) => unknown) => run(client),
}));
vi.mock("./crypto", () => ({ encrypt: (plain: string) => plain }));
vi.mock("./arca", () => ({
  loadArcaConfig: async () => ({
    cuit: 20123456786,
    environment: "homologacion",
    pointOfSale: 3,
    issuerIvaCondition: "responsable_inscripto",
    facturaALeyenda: false,
    certificatePem: "test-cert",
    privateKeyPem: "test-key",
  }),
  getArcaClient: () => ({ wsfe: harness.wsfe }),
  getSetupClients: () => ({
    padron: harness.padron,
    wsfe: new WsfeClient({
      cuit: 20_123_456_786,
      endpoint: ARCA_ENDPOINTS.homologacion.wsfe,
      auth: { token: "test", sign: "test" },
      fetch: async () => new Response(
        '<Envelope><Body><FEParamGetPtosVentaResponse><FEParamGetPtosVentaResult>' +
        '<ResultGet><PtoVenta><Nro>3</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado></PtoVenta></ResultGet>' +
        '</FEParamGetPtosVentaResult></FEParamGetPtosVentaResponse></Body></Envelope>',
      ),
    }),
  }),
}));

const { invoiceOrder, settleTable } = await import("./settle");
const { checkService, lookupSettings } = await import("./settings");

const WSFE = ARCA_ENDPOINTS.homologacion.wsfe;

/** What every WSFE call threw on 2026-11-26. */
function connectionReset(operation: string): ArcaNetworkError {
  const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  return new ArcaNetworkError(
    `SOAP operation ${operation} could not reach ${WSFE}: read ECONNRESET`,
    { cause: new TypeError("fetch failed", { cause: reset }), endpoint: WSFE, operation },
  );
}

let convex: FakeConvex;
let arca: FakeWsfe;
let tableId: Id<"tables">;

beforeEach(async () => {
  convex = createFakeConvex({
    schema,
    modules: { config, invoices, menu, orders, sections, tables, tickets },
    functionName: getFunctionName,
    identity: { subject: "user_1", o: { id: "org_1", rol: "admin" } },
  });
  harness.convex = convex;
  arca = new FakeWsfe(connectionReset);
  harness.wsfe = arca.client as unknown as WsfeClient;
  const encrypted = { ciphertext: "AA==", iv: "AAAAAAAAAAAAAAAA", authTag: "AAAAAAAAAAAAAAAAAAAAAA==" };
  await convex.client.mutation(api.config.saveConfig, {
    cuit: 20123456786,
    environment: "homologacion",
    pointOfSale: 3,
    issuerIvaCondition: "responsable_inscripto",
    certificatePem: encrypted,
    privateKeyPem: encrypted,
  });
  const sectionId = await convex.client.mutation(api.sections.createSection, { name: "Salón" });
  tableId = await convex.client.mutation(api.tables.createTable, { sectionId, number: 4 });
  await seat();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Opens the table and orders two milanesas at $9.000. */
async function seat() {
  await convex.client.mutation(api.orders.openTable, { tableId });
  await convex.client.mutation(api.orders.addItem, {
    tableId,
    quantity: 2,
    newItem: { name: "Milanesa", category: "food", unitPriceCents: 900_000, saveToMenu: false },
  });
}

const OPERATION = "6f1d2a4e-6b0e-4d8e-9b9a-3d1c2b4a5e6f";

/** Settles the table with a Factura B to a DNI, as the table page sends it. */
function settleWithFacturaB(extra: { operationId?: string; acceptsPending?: boolean } = {}) {
  return settleTable({
    data: {
      tableId,
      paymentMethod: "card",
      expectedTotalCents: 1_800_000,
      emitInvoice: true,
      invoiceClass: "B",
      receptorDoc: "30111222",
      ...extra,
    },
  });
}

function onlyOrder() {
  const [order] = convex.rows("orders");
  return order!;
}

/** The claim a comanda's factura is emitted under, whatever key the page sent. */
function orderKey() {
  return `invoice-order:${onlyOrder()._id}`;
}

describe("settleTable while ARCA does not answer", () => {
  it("settles the table with its factura pending", async () => {
    arca.down = true;
    const result = await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });

    expect(result).toEqual({
      totalCents: 1_800_000,
      invoice: null,
      invoicePending: { invoiceClass: "B" },
    });
    expect(onlyOrder()).toMatchObject({
      status: "closed",
      payment: { method: "card", totalCents: 1_800_000 },
      pendingInvoice: { operationId: orderKey(), invoiceClass: "B", receptorDoc: "30111222" },
    });
    expect(convex.row(tableId)).toMatchObject({ state: "available" });
    expect(convex.rows("invoices")).toEqual([]);
    // Nothing was asked of ARCA, so the claim is free for the retry.
    expect(convex.rows("invoiceOperations")).toEqual([]);
    expect(await convex.client.query(api.orders.listRecentOrders, {})).toMatchObject([
      { pendingInvoice: { invoiceClass: "B", receptor: "30111222" }, invoiceId: null },
    ]);
  });

  it("keeps the table open, saying so in Spanish, for a page loaded before the pending outcome", async () => {
    arca.down = true;
    await expect(settleWithFacturaB()).rejects.toThrow(
      "Cobro de mesa: ARCA no responde (facturación electrónica, wswhomo.afip.gov.ar). " +
        "Suele ser una caída momentánea de ARCA: probá de nuevo en unos minutos.",
    );
    expect(onlyOrder().status).toBe("open");
    expect(convex.row(tableId)).toMatchObject({ state: "occupied" });
  });

  it("settles it pending too when the WSAA login in front of WSFE cannot reach ARCA", async () => {
    const wsaa = ARCA_ENDPOINTS.homologacion.wsaa;
    harness.wsfe = {
      ...arca.client,
      FECompUltimoAutorizado: async () => {
        throw new ArcaAuthError("WSAA loginCms failed: fetch failed", {
          cause: new ArcaNetworkError("SOAP operation loginCms could not reach WSAA", { endpoint: wsaa }),
        });
      },
    } as unknown as WsfeClient;
    const result = await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    expect(result.invoicePending).toEqual({ invoiceClass: "B" });
  });
});

describe("Reintentar factura", () => {
  it("recovers the factura ARCA authorized when its answer got lost, without emitting another", async () => {
    arca.loseNextAnswer = true;
    const settled = await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    expect(settled.invoicePending).toEqual({ invoiceClass: "B" });
    expect(arca.solicitudes).toBe(1);
    expect(convex.rows("invoiceOperations")).toMatchObject([
      { operationId: orderKey(), status: "ambiguous", attempt: { voucherNumber: 1 } },
    ]);
    const orderId = onlyOrder()._id;

    // While ARCA is still down the retry fails in Spanish and the comanda stays pending.
    await expect(invoiceOrder({ data: { orderId, invoiceClass: "B" } })).rejects.toThrow(
      /^Facturación de comanda: ARCA no responde \(facturación electrónica/,
    );
    expect(onlyOrder().pendingInvoice).toBeDefined();

    arca.down = false;
    // The class sent is ignored: the retry repeats the pending factura.
    const invoice = await invoiceOrder({
      data: { orderId, invoiceClass: "A", receptorCuit: "30-22222222-9" },
    });

    expect(invoice).toMatchObject({
      status: "approved",
      invoiceClass: "B",
      voucherNumber: 1,
      cae: "70000000000001",
    });
    expect(arca.solicitudes).toBe(1);
    const [row] = convex.rows("invoices");
    expect(row).toMatchObject({
      status: "approved",
      orderId,
      operationId: orderKey(),
      amount: 18_000,
      receptorDocTipo: 96,
      receptorDocNro: 30111222,
    });
    expect(onlyOrder()).toMatchObject({ invoiceId: row!._id });
    expect(onlyOrder().pendingInvoice).toBeUndefined();
  });

  it("emits the factura when ARCA never got the first request", async () => {
    arca.down = true;
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    arca.down = false;

    const invoice = await invoiceOrder({ data: { orderId: onlyOrder()._id, invoiceClass: "B" } });

    expect(invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
  });

  it("sends the comanda back to settled without factura after a rejection", async () => {
    arca.down = true;
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    arca.down = false;
    arca.rejectNext = { Code: 10015, Msg: "El documento del receptor no es válido." };
    const orderId = onlyOrder()._id;

    const rejected = await invoiceOrder({ data: { orderId, invoiceClass: "B" } });

    expect(rejected.status).toBe("rejected");
    expect(onlyOrder().pendingInvoice).toBeUndefined();
    expect(onlyOrder().invoiceId).toBeUndefined();
    const invoice = await invoiceOrder({ data: { orderId, invoiceClass: "B" } });
    expect(invoice.status).toBe("approved");
  });

  it("refuses a comanda that already has its factura", async () => {
    arca.down = true;
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    arca.down = false;
    const orderId = onlyOrder()._id;
    await invoiceOrder({ data: { orderId, invoiceClass: "B" } });

    await expect(invoiceOrder({ data: { orderId, invoiceClass: "B" } })).rejects.toThrow(
      "Esa comanda ya tiene su factura.",
    );
    expect(convex.rows("invoices")).toHaveLength(1);
  });
});

describe("review findings", () => {
  const encrypted = { ciphertext: "AA==", iv: "AAAAAAAAAAAAAAAA", authTag: "AAAAAAAAAAAAAAAAAAAAAA==" };
  const issuer = {
    cuit: 20123456786,
    pointOfSale: 3,
    issuerIvaCondition: "responsable_inscripto" as const,
    certificatePem: encrypted,
    privateKeyPem: encrypted,
  };

  it("does not look the voucher up under another CUIT or environment than the one that asked for it", async () => {
    arca.loseNextAnswer = true;
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    arca.down = false;
    const orderId = onlyOrder()._id;
    await convex.client.mutation(api.config.saveConfig, { ...issuer, environment: "production" });

    await expect(invoiceOrder({ data: { orderId, invoiceClass: "B" } })).rejects.toThrow(
      /con el CUIT 20123456786 en homologación .* Volvé a esa configuración/,
    );
    // Nothing was asked of ARCA, and the claim still knows the voucher.
    expect(arca.solicitudes).toBe(1);
    expect(convex.rows("invoiceOperations")).toMatchObject([
      { status: "ambiguous", attempt: { voucherNumber: 1 } },
    ]);
    expect(onlyOrder().pendingInvoice).toBeDefined();

    await convex.client.mutation(api.config.saveConfig, { ...issuer, environment: "homologacion" });
    const invoice = await invoiceOrder({ data: { orderId, invoiceClass: "B" } });
    expect(invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
  });

  it("refuses to send a class or receiver other than the ones the comanda is flagged with", async () => {
    arca.down = true;
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });

    await expect(
      convex.client.mutation(api.orders.markPendingInvoice, {
        orderId: onlyOrder()._id,
        pendingInvoice: { operationId: orderKey(), invoiceClass: "B", receptorDoc: "20999888" },
      }),
    ).rejects.toThrow("Ya hay una factura en curso para esta comanda.");
    expect(onlyOrder().pendingInvoice).toMatchObject({ receptorDoc: "30111222" });
  });

  it("gives the comanda the factura already authorized for it when it is then closed without one", async () => {
    // ARCA approves and the factura is recorded, but closing the table fails.
    const close = orders.closeOrder as unknown as { _handler: (...args: unknown[]) => unknown };
    vi.spyOn(close, "_handler").mockRejectedValueOnce(new Error("Convex no respondió"));
    await expect(
      settleWithFacturaB({ operationId: OPERATION, acceptsPending: true }),
    ).rejects.toThrow("Convex no respondió");

    await settleTable({
      data: { tableId, paymentMethod: "cash", expectedTotalCents: 1_800_000, emitInvoice: false },
    });

    const [invoice] = convex.rows("invoices");
    expect(onlyOrder()).toMatchObject({ status: "closed", invoiceId: invoice!._id });
    // The history has no second factura to offer.
    await expect(
      invoiceOrder({ data: { orderId: onlyOrder()._id, invoiceClass: "B" } }),
    ).rejects.toThrow("Esa comanda ya tiene su factura.");
    expect(arca.solicitudes).toBe(1);
  });

  it("settles with the factura the comanda already has when another request asks for one", async () => {
    const close = orders.closeOrder as unknown as { _handler: (...args: unknown[]) => unknown };
    vi.spyOn(close, "_handler").mockRejectedValueOnce(new Error("Convex no respondió"));
    await expect(
      settleWithFacturaB({ operationId: OPERATION, acceptsPending: true }),
    ).rejects.toThrow("Convex no respondió");

    // The page was reloaded: a new key, and here another class too.
    const again = await settleTable({
      data: {
        tableId,
        orderId: onlyOrder()._id,
        paymentMethod: "card",
        expectedTotalCents: 1_800_000,
        emitInvoice: true,
        invoiceClass: "A",
        receptorCuit: "30-22222222-9",
        operationId: "0b6f4c8e-1d2a-4f3b-8c9d-7e6a5b4c3d2e",
        acceptsPending: true,
      },
    });

    expect(again.invoice).toMatchObject({ status: "approved", voucherType: 6, voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
    expect(convex.rows("invoices")).toHaveLength(1);
    expect(onlyOrder()).toMatchObject({ status: "closed", invoiceId: convex.rows("invoices")[0]!._id });
  });

  it("recovers the factura from a reloaded page when the answer was lost and the table could not be closed", async () => {
    // ARCA authorizes, its answer is lost, and settling the table pending fails too.
    arca.loseNextAnswer = true;
    const close = orders.closeOrder as unknown as { _handler: (...args: unknown[]) => unknown };
    vi.spyOn(close, "_handler").mockRejectedValueOnce(new Error("Convex no respondió"));
    await expect(
      settleWithFacturaB({ operationId: OPERATION, acceptsPending: true }),
    ).rejects.toThrow(/^Cobro de mesa: /);
    expect(onlyOrder().status).toBe("open");
    expect(arca.solicitudes).toBe(1);

    // The page was reloaded, so it sends another key: the claim is the comanda's.
    arca.down = false;
    const again = await settleWithFacturaB({
      operationId: "0b6f4c8e-1d2a-4f3b-8c9d-7e6a5b4c3d2e",
      acceptsPending: true,
    });

    expect(again.invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
    expect(convex.rows("invoices")).toHaveLength(1);
    expect(onlyOrder()).toMatchObject({ status: "closed", invoiceId: convex.rows("invoices")[0]!._id });
  });

  it("does not charge another comanda than the one on the cashier's screen", async () => {
    const onScreen = onlyOrder()._id;
    await convex.client.mutation(api.orders.cancelOrder, { tableId });
    await seat();
    arca.down = true;

    await expect(
      settleTable({
        data: {
          tableId,
          orderId: onScreen,
          paymentMethod: "card",
          expectedTotalCents: 1_800_000,
          emitInvoice: true,
          invoiceClass: "B",
          operationId: OPERATION,
          acceptsPending: true,
        },
      }),
    ).rejects.toThrow("La mesa 4 ya tiene otra comanda");
    expect(convex.rows("orders").map((order) => order.status)).toEqual(["canceled", "open"]);
  });

  it("links the factura a retry recorded when the stalled request then settles the table pending", async () => {
    // The retry's factura is recorded with the comanda still open.
    const close = orders.closeOrder as unknown as { _handler: (...args: unknown[]) => unknown };
    vi.spyOn(close, "_handler").mockRejectedValueOnce(new Error("Convex no respondió"));
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true }).catch(() => undefined);

    // The stalled request learns it got no answer and settles the table pending.
    await convex.client.mutation(api.orders.closeOrder, {
      tableId,
      orderId: onlyOrder()._id,
      method: "card",
      expectedTotalCents: 1_800_000,
      pendingInvoice: { operationId: orderKey(), invoiceClass: "B", receptorDoc: "30111222" },
    });

    expect(onlyOrder()).toMatchObject({ status: "closed", invoiceId: convex.rows("invoices")[0]!._id });
    expect(onlyOrder().pendingInvoice).toBeUndefined();
  });

  it("does not close another comanda than the one being charged", async () => {
    const charged = onlyOrder()._id;
    await convex.client.mutation(api.orders.cancelOrder, { tableId });
    await seat();

    await expect(
      convex.client.mutation(api.orders.closeOrder, {
        tableId,
        orderId: charged,
        method: "card",
        expectedTotalCents: 1_800_000,
        pendingInvoice: { operationId: OPERATION, invoiceClass: "B" },
      }),
    ).rejects.toThrow("La mesa 4 ya tiene otra comanda");
    expect(convex.rows("orders").map((order) => order.status)).toEqual(["canceled", "open"]);
  });

  it("keeps a comanda waiting on its factura in the history after 50 newer visits", async () => {
    arca.down = true;
    await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });
    const waiting = onlyOrder()._id;
    for (let visit = 0; visit < 51; visit += 1) {
      await seat();
      await settleTable({
        data: { tableId, paymentMethod: "cash", expectedTotalCents: 1_800_000, emitInvoice: false },
      });
    }

    const history = await convex.client.query(api.orders.listRecentOrders, {});
    expect(history).toHaveLength(51);
    expect(history.at(-1)).toMatchObject({ _id: waiting, pendingInvoice: { invoiceClass: "B" } });
  });
});

describe("settleTable with ARCA answering", () => {
  it("emits under the claim and links the factura to the comanda", async () => {
    const result = await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });

    expect(result.invoice).toMatchObject({ status: "approved", voucherNumber: 1, pointOfSale: 3 });
    expect(onlyOrder()).toMatchObject({ status: "closed", invoiceId: convex.rows("invoices")[0]!._id });
    expect(convex.rows("invoiceOperations")).toMatchObject([{ status: "recorded" }]);
  });

  it("settles with the factura already authorized when the same request comes back", async () => {
    // The factura gets recorded, but closing the table fails.
    const close = orders.closeOrder as unknown as { _handler: (...args: unknown[]) => unknown };
    vi.spyOn(close, "_handler").mockRejectedValueOnce(new Error("Convex no respondió"));
    await expect(
      settleWithFacturaB({ operationId: OPERATION, acceptsPending: true }),
    ).rejects.toThrow("Cobro de mesa: Convex no respondió");
    expect(onlyOrder().status).toBe("open");
    expect(arca.solicitudes).toBe(1);

    const replay = await settleWithFacturaB({ operationId: OPERATION, acceptsPending: true });

    expect(replay.invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
    expect(convex.rows("invoices")).toHaveLength(1);
    expect(onlyOrder()).toMatchObject({ status: "closed", invoiceId: convex.rows("invoices")[0]!._id });
  });

  it("still emits for a page loaded before claims existed", async () => {
    const result = await settleWithFacturaB();

    expect(result.invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(convex.rows("invoices")[0]!.operationId).toBeUndefined();
    expect(convex.rows("invoiceOperations")).toEqual([]);
  });
});

describe("Facturar a comanda settled without factura", () => {
  it("issues the factura the cashier asks for", async () => {
    await settleTable({
      data: { tableId, paymentMethod: "cash", expectedTotalCents: 1_800_000, emitInvoice: false },
    });
    const orderId = onlyOrder()._id;

    const invoice = await invoiceOrder({
      data: { orderId, invoiceClass: "A", receptorCuit: "30-22222222-9" },
    });

    expect(invoice).toMatchObject({ status: "approved", invoiceClass: "A", voucherType: 1 });
    expect(convex.rows("invoices")[0]).toMatchObject({
      orderId,
      operationId: `invoice-order:${orderId}`,
      amount: 18_000,
    });
    expect(onlyOrder().invoiceId).toBe(convex.rows("invoices")[0]!._id);
  });

  it("leaves the comanda waiting on that factura when ARCA does not answer", async () => {
    await settleTable({
      data: { tableId, paymentMethod: "cash", expectedTotalCents: 1_800_000, emitInvoice: false },
    });
    const orderId = onlyOrder()._id;
    arca.down = true;

    await expect(
      invoiceOrder({ data: { orderId, invoiceClass: "B", receptorDoc: "30111222" } }),
    ).rejects.toThrow(/^Facturación de comanda: ARCA no responde/);
    expect(onlyOrder().pendingInvoice).toEqual({
      operationId: `invoice-order:${orderId}`,
      invoiceClass: "B",
      receptorDoc: "30111222",
    });
  });

  it("leaves no flag behind when the request is refused before ARCA is asked", async () => {
    await settleTable({
      data: { tableId, paymentMethod: "cash", expectedTotalCents: 1_800_000, emitInvoice: false },
    });
    const orderId = onlyOrder()._id;

    await expect(invoiceOrder({ data: { orderId, invoiceClass: "A" } })).rejects.toThrow(
      "La Factura A requiere el CUIT del receptor.",
    );
    expect(onlyOrder().pendingInvoice).toBeUndefined();
  });

  it("refuses a canceled comanda", async () => {
    await convex.client.mutation(api.orders.cancelOrder, { tableId });
    await expect(
      invoiceOrder({ data: { orderId: onlyOrder()._id, invoiceClass: "B" } }),
    ).rejects.toThrow("Esa comanda ya tiene su factura.");
  });
});

describe("other ARCA failures", () => {
  it("read in Spanish on the connection test and the padrón lookup", async () => {
    arca.down = true;
    await expect(checkService()).rejects.toThrow(
      "Prueba de conexión: ARCA no responde (facturación electrónica, wswhomo.afip.gov.ar).",
    );
    const wsaa = ARCA_ENDPOINTS.homologacion.wsaa;
    harness.padron = new PadronClient({
      cuit: 20_123_456_786,
      endpoint: ARCA_ENDPOINTS.homologacion.padron,
      auth: async () => {
        throw new ArcaAuthError("WSAA loginCms failed: fetch failed", {
          cause: new ArcaNetworkError("SOAP operation loginCms could not reach WSAA", { endpoint: wsaa }),
        });
      },
    });
    const data = { cuit: "30-22222222-9", environment: "homologacion" as const };
    await expect(lookupSettings({ data })).resolves.toEqual({
      points: [3],
      padronError: expect.stringContaining("ARCA no responde (autenticación, wsaahomo.afip.gov.ar)."),
    });
  });
});
