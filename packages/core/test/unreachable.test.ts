import { describe, expect, it } from "vitest";
import {
  ArcaAmbiguousEmissionError,
  ArcaAuthError,
  ArcaEmissionPendingError,
  ArcaNetworkError,
  ArcaSoapFaultError,
  ARCA_ENDPOINTS,
  describeErrorChain,
  isUnansweredEmission,
  unreachableArcaError,
} from "../src";
import { arcaUnreachableMessage, describeErrorForUser, describePadronErrorForUser } from "../src/invoice";

/** What the SDK threw on 2026-11-26, when servicios1.afip.gov.ar reset every TLS handshake. */
function wsfeReset(operation = "FECompUltimoAutorizado"): ArcaNetworkError {
  const endpoint = ARCA_ENDPOINTS.production.wsfe;
  const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  return new ArcaNetworkError(
    `SOAP operation ${operation} could not reach ${endpoint}: ${describeErrorChain(reset)}`,
    { cause: new TypeError("fetch failed", { cause: reset }), endpoint, operation },
  );
}

/** A WSAA login that never reached ARCA, as performWsaaLogin wraps it. */
function wsaaUnreachable(): ArcaAuthError {
  const endpoint = ARCA_ENDPOINTS.production.wsaa;
  const network = new ArcaNetworkError(`SOAP operation loginCms could not reach ${endpoint}: fetch failed`, {
    endpoint,
    operation: "loginCms",
  });
  return new ArcaAuthError(`WSAA loginCms failed: ${network.message}`, {
    cause: network,
    endpoint,
    operation: "loginCms",
  });
}

const VOUCHER = { pointOfSale: 3, voucherType: 11, voucherNumber: 43 };

describe("unreachableArcaError", () => {
  it("finds the network failure of a web service call or of the WSAA login in front of it", () => {
    const reset = wsfeReset();
    expect(unreachableArcaError(reset)).toBe(reset);
    const login = wsaaUnreachable();
    expect(unreachableArcaError(login)).toBe(login.cause);
  });

  it("is undefined when ARCA did answer", () => {
    const fault = new ArcaSoapFaultError("cms.cert.untrusted", { faultString: "Certificado no emitido por AC de confianza" });
    expect(unreachableArcaError(new ArcaAuthError("WSAA loginCms failed", { cause: fault }))).toBeUndefined();
    expect(unreachableArcaError(fault)).toBeUndefined();
    expect(unreachableArcaError(new Error("El importe debe ser mayor a cero"))).toBeUndefined();
    expect(unreachableArcaError(undefined)).toBeUndefined();
  });
});

describe("isUnansweredEmission", () => {
  it("is true when the request went out without an answer, or never reached ARCA", () => {
    expect(isUnansweredEmission(new ArcaAmbiguousEmissionError(VOUCHER, wsfeReset("FECAESolicitar")))).toBe(true);
    expect(isUnansweredEmission(wsfeReset())).toBe(true);
    expect(isUnansweredEmission(wsaaUnreachable())).toBe(true);
  });

  it("is false when ARCA or a validation said no", () => {
    expect(isUnansweredEmission(new ArcaSoapFaultError("Server was unable to process request"))).toBe(false);
    expect(isUnansweredEmission(new ArcaAuthError("Invalid WSAA private key PEM."))).toBe(false);
    expect(isUnansweredEmission(new Error("La Factura A requiere el CUIT del receptor."))).toBe(false);
  });
});

describe("describeErrorChain", () => {
  it("stops before the first cause `stopAt` matches, never at the error itself", () => {
    const error = new Error("outer", { cause: new Error("middle", { cause: new Error("inner") }) });
    expect(describeErrorChain(error, { stopAt: (e) => (e as Error).message === "middle" })).toBe("outer");
    expect(describeErrorChain(error, { stopAt: (e) => (e as Error).message === "outer" })).toBe(
      "outer: middle: inner",
    );
  });
});

describe("arcaUnreachableMessage", () => {
  it("names the service and host that could not be reached", () => {
    expect(arcaUnreachableMessage(ARCA_ENDPOINTS.production.wsfe)).toBe(
      "ARCA no responde (facturación electrónica, servicios1.afip.gov.ar). " +
        "Suele ser una caída momentánea de ARCA: probá de nuevo en unos minutos.",
    );
    expect(arcaUnreachableMessage(ARCA_ENDPOINTS.homologacion.wsaa)).toMatch(
      /^ARCA no responde \(autenticación, wsaahomo\.afip\.gov\.ar\)\./,
    );
    expect(arcaUnreachableMessage(ARCA_ENDPOINTS.production.padron)).toMatch(
      /^ARCA no responde \(padrón, aws\.arca\.gob\.ar\)\./,
    );
  });

  it("does without the parts it cannot tell", () => {
    expect(arcaUnreachableMessage(undefined)).toMatch(/^ARCA no responde\. Suele/);
    expect(arcaUnreachableMessage("not a url")).toMatch(/^ARCA no responde\. Suele/);
  });
});

describe("describeErrorForUser", () => {
  it("reads an unreachable ARCA in Spanish, without the socket error", () => {
    const message = describeErrorForUser(wsfeReset());
    expect(message).toBe(arcaUnreachableMessage(ARCA_ENDPOINTS.production.wsfe));
    expect(message).not.toMatch(/ECONNRESET|SOAP/);
    // The WSAA login is named as what failed, not WSFE behind it.
    expect(describeErrorForUser(wsaaUnreachable())).toMatch(/autenticación, wsaa\.afip\.gov\.ar/);
  });

  it("keeps the app's message over a network failure, without the SDK's English under it", () => {
    const ambiguous = new ArcaAmbiguousEmissionError(VOUCHER, wsfeReset("FECAESolicitar"));
    const wrapped = new Error("No se pudo confirmar si ARCA autorizó el comprobante. Reintentá sin cambiar los datos.", {
      cause: ambiguous,
    });
    expect(describeErrorForUser(wrapped)).toBe(
      "No se pudo confirmar si ARCA autorizó el comprobante. Reintentá sin cambiar los datos.",
    );
    expect(describeErrorForUser(ambiguous)).toMatch(/^No se pudo confirmar si ARCA autorizó/);
    const busy = new Error("Ya hay una emisión en curso para este comprobante.", {
      cause: new ArcaEmissionPendingError("An emission for this operation is already in progress."),
    });
    expect(describeErrorForUser(busy)).toBe("Ya hay una emisión en curso para este comprobante.");
  });

  it("keeps the whole chain of any other failure", () => {
    const fault = new ArcaSoapFaultError("SOAP fault: Computador no autorizado a acceder al servicio");
    const login = new ArcaAuthError(`WSAA loginCms failed: ${fault.message}`, { cause: fault });
    expect(describeErrorForUser(login)).toBe(describeErrorChain(login));
    expect(describeErrorForUser(new Error("El importe debe ser mayor a cero"))).toBe(
      "El importe debe ser mayor a cero",
    );
  });
});

describe("describePadronErrorForUser", () => {
  it.each([
    new ArcaSoapFaultError("Denied", { faultCode: "coe.notAuthorized" }),
    new ArcaSoapFaultError("Denied", { faultCode: "ns2:coe.notAuthorized" }),
    new ArcaSoapFaultError("Computador no autorizado a acceder al servicio"),
  ])("identifies a missing service authorization (%s)", (cause) => {
    const login = new ArcaAuthError("WSAA loginCms failed", { cause });
    expect(describePadronErrorForUser(login)).toContain("Falta autorizar tu certificado.");
  });

  it("does not suggest linking the service for other authentication failures", () => {
    const login = new ArcaAuthError("WSAA loginCms failed", {
      cause: new ArcaSoapFaultError("Untrusted certificate", { faultCode: "cms.cert.untrusted" }),
    });
    expect(describePadronErrorForUser(login)).toBe(
      "No se pudo iniciar sesión en ARCA. Revisá el certificado y la clave privada y volvé a intentar.",
    );
  });

  it("keeps the usual messages for connectivity and validation errors", () => {
    const login = wsaaUnreachable();
    expect(describePadronErrorForUser(login)).toBe(describeErrorForUser(login));
    const invalid = new Error("El CUIT ingresado no es válido.");
    expect(describePadronErrorForUser(invalid)).toBe(invalid.message);
  });
});
