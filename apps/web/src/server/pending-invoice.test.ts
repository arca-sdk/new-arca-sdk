/**
 * The factura left pending when ARCA does not answer, end to end on the
 * server: the real server functions, the real Convex handlers (on an
 * in-memory deployment, see @arca-sdk/config/convex-fake) and the real
 * emission and reconciliation of @arca-sdk/core, against a scripted WSFE
 * (see @arca-sdk/config/wsfe-fake) that can drop connections the way
 * servicios1.afip.gov.ar did on 2026-11-26.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ARCA_ENDPOINTS, ArcaAuthError, ArcaNetworkError, ArcaSoapFaultError, PadronClient } from "@arca-sdk/core";
import { WsfeClient } from "@arca-sdk/core";
import { createFakeConvex, type FakeConvex } from "@arca-sdk/config/convex-fake";
import { FakeWsfe } from "@arca-sdk/config/wsfe-fake";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import * as analytics from "../../convex/analytics";
import * as config from "../../convex/config";
import * as invoices from "../../convex/invoices";
import * as sales from "../../convex/sales";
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
vi.mock("@clerk/tanstack-react-start/server", () => ({
  auth: async () => ({ userId: "user_1" }),
}));
vi.mock("./auth", () => ({
  requireSession: async () => ({ userId: "user_1", convex: harness.convex.client }),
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

const { checkService, createCreditNote, createInvoice, createSale, invoiceSale, lookupSettings, saveSettings } =
  await import("./functions");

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

beforeEach(async () => {
  convex = createFakeConvex({
    schema,
    modules: { analytics, config, invoices, sales, tickets },
    functionName: getFunctionName,
    identity: { subject: "user_1" },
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
});

const OPERATION = "6f1d2a4e-6b0e-4d8e-9b9a-3d1c2b4a5e6f";

/** A Factura B for $12.500 to a DNI, as the home page sends it. */
function facturaB(extra: { acceptsPending?: boolean; operationId?: string } = {}) {
  return createInvoice({
    data: {
      amountCents: 1_250_000,
      invoiceClass: "B",
      receptorDoc: "30111222",
      operationId: extra.operationId ?? OPERATION,
      utcOffsetMinutes: -180,
      ...(extra.acceptsPending === undefined ? {} : { acceptsPending: extra.acceptsPending }),
    },
  });
}

function totals() {
  const [day] = convex.rows("dailyTotals");
  return day && {
    tickets: day.tickets,
    invoicedCents: day.invoicedCents,
    salesCents: day.salesCents,
  };
}

describe("createInvoice while ARCA does not answer", () => {
  it("records the sale as a ticket waiting on its factura", async () => {
    arca.down = true;
    const result = await facturaB({ acceptsPending: true });

    expect(result).toEqual({
      status: "pending",
      sale: { createdAt: expect.any(Number), totalCents: 1_250_000 },
    });
    const [sale] = convex.rows("sales");
    expect(sale).toMatchObject({
      totalCents: 1_250_000,
      operationId: OPERATION,
      pendingInvoice: { operationId: OPERATION, invoiceClass: "B", receptorDoc: "30111222" },
    });
    expect(convex.rows("invoices")).toEqual([]);
    // Nothing was asked of ARCA, so the claim is free for the retry.
    expect(convex.rows("invoiceOperations")).toEqual([]);
    expect(totals()).toEqual({ tickets: 1, invoicedCents: 0, salesCents: 1_250_000 });
  });

  it("keeps failing, in Spanish and recording nothing, for a page loaded before the pending outcome", async () => {
    arca.down = true;
    const error = (await facturaB().then(
      () => undefined,
      (caught: unknown) => caught,
    )) as Error;

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(
      "Creación de factura: ARCA no responde (facturación electrónica, " +
        "wswhomo.afip.gov.ar). Suele ser una caída momentánea de ARCA: " +
        "probá de nuevo en unos minutos.",
    );
    expect(convex.rows("sales")).toEqual([]);
    expect(convex.rows("invoiceOperations")).toEqual([]);
  });

  it("answers a replay of the same request with the same pending ticket, not a second one", async () => {
    arca.down = true;
    const first = await facturaB({ acceptsPending: true });
    const replay = await facturaB({ acceptsPending: true });

    expect(replay).toEqual(first);
    expect(convex.rows("sales")).toHaveLength(1);
  });

  it("says the sale is already saved when the replay of a pending ticket is rejected", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    arca.rejectNext = { Code: 10015, Msg: "El documento del receptor no es válido." };

    // The page never got the "pending" answer, so it resends the request.
    await expect(facturaB({ acceptsPending: true })).rejects.toThrow(
      "Creación de factura: ARCA rechazó la factura ([10015] El documento del " +
        "receptor no es válido.). La venta ya quedó guardada como ticket: no la " +
        "vuelvas a cargar. Facturala desde Últimos comprobantes.",
    );
    expect(convex.rows("sales")).toHaveLength(1);
  });

  it("does not save a pending ticket for an operation whose factura is already recorded", async () => {
    // A request that stalled past its claim's takeover, learning only now
    // that ARCA did not answer it.
    await facturaB();
    await expect(
      convex.client.mutation(api.sales.recordSale, {
        createdAt: Date.now(),
        totalCents: 1_250_000,
        operationId: OPERATION,
        pendingInvoice: { operationId: OPERATION, invoiceClass: "B" },
        utcOffsetMinutes: -180,
      }),
    ).rejects.toThrow("La factura de esta venta ya quedó registrada.");
    expect(convex.rows("sales")).toEqual([]);
  });

  it("invoices the saved ticket when the replay finds ARCA back", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    const replay = await facturaB({ acceptsPending: true });

    expect(replay).toMatchObject({ status: "approved", voucherNumber: 1, totalCents: 1_250_000 });
    const [sale] = convex.rows("sales");
    expect(convex.rows("sales")).toHaveLength(1);
    expect(sale!.invoiceId).toBe(convex.rows("invoices")[0]!._id);
  });
});

describe("Reintentar factura", () => {
  it("recovers the factura ARCA authorized when its answer got lost, without emitting another", async () => {
    arca.loseNextAnswer = true;
    const pending = await facturaB({ acceptsPending: true });
    expect(pending.status).toBe("pending");
    expect(arca.solicitudes).toBe(1);
    // The claim remembers the voucher that was asked for.
    expect(convex.rows("invoiceOperations")).toMatchObject([
      { operationId: OPERATION, status: "ambiguous", attempt: { voucherNumber: 1 } },
    ]);

    // While ARCA is still down the retry fails in Spanish and the ticket stays pending.
    const [sale] = convex.rows("sales");
    const stillDown = await invoiceSale({
      data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 },
    }).catch((caught: unknown) => caught as Error);
    expect((stillDown as Error).message).toMatch(/^Facturación de ticket: ARCA no responde/);
    expect((stillDown as Error).message).not.toMatch(/ECONNRESET|SOAP|FECompUltimoAutorizado/);
    expect(convex.row(sale!._id)!.pendingInvoice).toBeDefined();
    expect(convex.rows("invoiceOperations")).toMatchObject([
      { status: "ambiguous", attempt: { voucherNumber: 1 } },
    ]);

    arca.down = false;
    // The class sent is ignored: the retry repeats the pending factura.
    const invoice = await invoiceSale({
      data: { saleId: sale!._id, invoiceClass: "A", receptorCuit: "30-22222222-9", utcOffsetMinutes: -180 },
    });

    expect(invoice).toMatchObject({
      status: "approved",
      invoiceClass: "B",
      voucherNumber: 1,
      cae: "70000000000001",
      totalCents: 1_250_000,
      docTipo: 96,
      docNro: 30111222,
    });
    expect(arca.solicitudes).toBe(1);
    const [row] = convex.rows("invoices");
    expect(row).toMatchObject({ status: "approved", saleId: sale!._id, operationId: OPERATION });
    expect(convex.row(sale!._id)).toMatchObject({ invoiceId: row!._id });
    expect(convex.row(sale!._id)!.pendingInvoice).toBeUndefined();
    // The factura takes the ticket's place in the lists and in the day's totals.
    expect(await convex.client.query(api.sales.listSales, {})).toEqual([]);
    expect(totals()).toEqual({ tickets: 1, invoicedCents: 1_250_000, salesCents: 0 });
  });

  it("emits the factura when ARCA never got the first request", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    const [sale] = convex.rows("sales");

    const invoice = await invoiceSale({
      data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 },
    });

    expect(invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
  });

  it("sends the ticket back to plain after a rejection, to be corrected", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    arca.rejectNext = { Code: 10015, Msg: "El documento del receptor no es válido." };
    const [sale] = convex.rows("sales");

    const rejected = await invoiceSale({
      data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 },
    });

    expect(rejected.status).toBe("rejected");
    expect(convex.row(sale!._id)!.pendingInvoice).toBeUndefined();
    expect(convex.row(sale!._id)!.invoiceId).toBeUndefined();
    // Now it is invoiced as asked, here without a receiver.
    const invoice = await invoiceSale({
      data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 },
    });
    expect(invoice).toMatchObject({ status: "approved", docTipo: 99, docNro: 0 });
  });

  it("does not look the voucher up under another CUIT or environment than the one that asked for it", async () => {
    arca.loseNextAnswer = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    const [sale] = convex.rows("sales");
    const encrypted = { ciphertext: "AA==", iv: "AAAAAAAAAAAAAAAA", authTag: "AAAAAAAAAAAAAAAAAAAAAA==" };
    const issuer = {
      cuit: 20123456786,
      pointOfSale: 3,
      issuerIvaCondition: "responsable_inscripto" as const,
      certificatePem: encrypted,
      privateKeyPem: encrypted,
    };
    await convex.client.mutation(api.config.saveConfig, { ...issuer, environment: "production" });

    await expect(
      invoiceSale({ data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 } }),
    ).rejects.toThrow(/con el CUIT 20123456786 en homologación .* Volvé a esa configuración/);
    // Nothing was asked of ARCA, and the claim still knows the voucher.
    expect(arca.solicitudes).toBe(1);
    expect(convex.rows("invoiceOperations")).toMatchObject([
      { status: "ambiguous", attempt: { voucherNumber: 1 } },
    ]);
    expect(convex.row(sale!._id)!.pendingInvoice).toBeDefined();

    await convex.client.mutation(api.config.saveConfig, { ...issuer, environment: "homologacion" });
    const invoice = await invoiceSale({
      data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 },
    });
    expect(invoice).toMatchObject({ status: "approved", voucherNumber: 1 });
    expect(arca.solicitudes).toBe(1);
  });

  it("gives the factura to the ticket a stalled request saved while the retry was recovering it", async () => {
    // The retry took the claim over and found no saved sale; the stalled
    // request then saved the ticket, before the retry recorded the factura.
    await convex.client.mutation(api.invoices.claimOperation, { operationId: OPERATION });
    await convex.client.mutation(api.sales.recordSale, {
      createdAt: Date.now(),
      totalCents: 1_250_000,
      operationId: OPERATION,
      pendingInvoice: { operationId: OPERATION, invoiceClass: "B" },
      utcOffsetMinutes: -180,
    });
    const invoiceId = await convex.client.mutation(api.invoices.recordInvoice, {
      createdAt: Date.now(),
      environment: "homologacion",
      cuit: 20123456786,
      pointOfSale: 3,
      voucherType: 6,
      voucherNumber: 1,
      amount: 12_500,
      currency: "PES",
      status: "approved",
      cae: "70000000000001",
      operationId: OPERATION,
      utcOffsetMinutes: -180,
    });

    const [sale] = convex.rows("sales");
    expect(sale).toMatchObject({ invoiceId });
    expect(sale!.pendingInvoice).toBeUndefined();
    expect(convex.row(invoiceId as string)).toMatchObject({ saleId: sale!._id });
    expect(totals()).toEqual({ tickets: 1, invoicedCents: 1_250_000, salesCents: 0 });
  });

  it("takes the ticket out of the day it was counted in, whatever timezone the retry comes from", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    const [sale] = convex.rows("sales");

    // 14 hours east of the first request: another calendar day at any time.
    await invoiceSale({ data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: 660 } });

    const days = convex.rows("dailyTotals");
    expect(days.reduce((sum, day) => sum + (day.salesCents as number), 0)).toBe(0);
    expect(days.every((day) => (day.salesCents as number) === 0)).toBe(true);
    expect(days.reduce((sum, day) => sum + (day.tickets as number), 0)).toBe(1);
    expect(days.every((day) => (day.tickets as number) >= 0)).toBe(true);
  });

  it("refuses to send a class or receiver other than the ones the ticket is flagged with", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    const [sale] = convex.rows("sales");

    await expect(
      convex.client.mutation(api.sales.markPendingInvoice, {
        saleId: sale!._id,
        pendingInvoice: { operationId: OPERATION, invoiceClass: "B", receptorDoc: "20999888" },
      }),
    ).rejects.toThrow("Ya hay una factura en curso para este ticket.");
    expect(convex.row(sale!._id)!.pendingInvoice).toMatchObject({ receptorDoc: "30111222" });
  });

  it("refuses a ticket that already has its factura", async () => {
    arca.down = true;
    await facturaB({ acceptsPending: true });
    arca.down = false;
    const [sale] = convex.rows("sales");
    await invoiceSale({ data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 } });

    await expect(
      invoiceSale({ data: { saleId: sale!._id, invoiceClass: "B", utcOffsetMinutes: -180 } }),
    ).rejects.toThrow("Ese ticket ya tiene su factura");
    expect(convex.rows("invoices")).toHaveLength(1);
  });
});

describe("Facturar a ticket recorded without invoice", () => {
  async function ticket() {
    await createSale({
      data: { amountCents: 500_000, operationId: "0b6f4c8e-1d2a-4f3b-8c9d-7e6a5b4c3d2e", utcOffsetMinutes: -180 },
    });
    return convex.rows("sales")[0]!;
  }

  it("issues the factura the user asks for and moves the ticket's total to it", async () => {
    const sale = await ticket();
    const invoice = await invoiceSale({
      data: { saleId: sale._id, invoiceClass: "A", receptorCuit: "30-22222222-9", utcOffsetMinutes: -180 },
    });

    expect(invoice).toMatchObject({ status: "approved", invoiceClass: "A", voucherType: 1, totalCents: 500_000 });
    expect(convex.rows("invoices")[0]).toMatchObject({ saleId: sale._id, operationId: `invoice-sale:${sale._id}` });
    expect(totals()).toEqual({ tickets: 1, invoicedCents: 500_000, salesCents: 0 });
  });

  it("leaves the ticket waiting on that factura when ARCA does not answer", async () => {
    const sale = await ticket();
    arca.down = true;

    await expect(
      invoiceSale({ data: { saleId: sale._id, invoiceClass: "B", receptorDoc: "30111222", utcOffsetMinutes: -180 } }),
    ).rejects.toThrow(/^Facturación de ticket: ARCA no responde \(facturación electrónica/);
    expect(convex.row(sale._id)!.pendingInvoice).toEqual({
      operationId: `invoice-sale:${sale._id}`,
      invoiceClass: "B",
      receptorDoc: "30111222",
    });
  });

  it("leaves no flag behind when the request is refused before ARCA is asked", async () => {
    const sale = await ticket();

    await expect(
      invoiceSale({ data: { saleId: sale._id, invoiceClass: "A", utcOffsetMinutes: -180 } }),
    ).rejects.toThrow("La Factura A requiere el CUIT del receptor.");
    expect(convex.row(sale._id)!.pendingInvoice).toBeUndefined();
  });
});

describe("other ARCA failures", () => {
  it("reads in Spanish on the connection test", async () => {
    arca.down = true;
    await expect(checkService()).rejects.toThrow(
      "Prueba de conexión: ARCA no responde (facturación electrónica, wswhomo.afip.gov.ar).",
    );
  });

  it("rejects incomplete PEMs before manual setup can overwrite the saved credentials", async () => {
    const write = vi.spyOn(convex.client, "mutation");
    await expect(saveSettings({
      data: {
        cuit: 20_123_456_786,
        environment: "homologacion",
        pointOfSale: 3,
        issuerIvaCondition: "responsable_inscripto",
        certificatePem: "-----BEGIN CERTIFICATE-----",
        privateKeyPem: "-----BEGIN PRIVATE KEY-----",
      },
    })).rejects.toThrow("formato PEM");
    expect(write).not.toHaveBeenCalled();
  });

  it("tells an unreachable WSAA apart from a certificate not linked to the padrón", async () => {
    const clientWithFailedLogin = (error: ArcaAuthError) =>
      new PadronClient({
        cuit: 20_123_456_786,
        endpoint: ARCA_ENDPOINTS.homologacion.padron,
        auth: async () => Promise.reject(error),
      });
    const wsaa = ARCA_ENDPOINTS.homologacion.wsaa;
    const unreachable = new ArcaAuthError("WSAA loginCms failed: fetch failed", {
      cause: new ArcaNetworkError("SOAP operation loginCms could not reach WSAA", { endpoint: wsaa }),
    });
    harness.padron = clientWithFailedLogin(unreachable);
    const data = { cuit: "30-22222222-9", environment: "homologacion" as const };
    await expect(lookupSettings({ data })).resolves.toEqual({
      points: [3],
      padronError: expect.stringContaining("ARCA no responde (autenticación, wsaahomo.afip.gov.ar)."),
    });

    const faultString = "Computador no autorizado a acceder al servicio";
    const faultCode = "ns1:coe.notAuthorized";
    const refused = new ArcaAuthError(`WSAA loginCms failed: ${faultString}`, {
      cause: new ArcaSoapFaultError(`SOAP operation loginCms failed: ${faultCode}: ${faultString}`, {
        faultCode,
        faultString,
      }),
    });
    harness.padron = clientWithFailedLogin(refused);
    await expect(lookupSettings({ data })).resolves.toEqual({
      points: [3],
      padronError:
        "Falta autorizar tu certificado. " +
        "En el Administrador de Relaciones de Clave Fiscal de ARCA, " +
        "vinculalo a «Consulta a Padrón — Constancia de Inscripción» y volvé a intentar.",
    });
  });

  it("reads in Spanish on a nota de crédito", async () => {
    const invoice = await facturaB();
    expect(invoice.status).toBe("approved");
    arca.down = true;
    const [row] = convex.rows("invoices");

    await expect(
      createCreditNote({ data: { invoiceId: row!._id, utcOffsetMinutes: -180 } }),
    ).rejects.toThrow(
      "Creación de nota de crédito: ARCA no responde (facturación electrónica, wswhomo.afip.gov.ar).",
    );
  });
});
