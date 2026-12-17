import * as Effect from "effect/Effect";
import { resolveAuthTicketEffect, type ArcaAuthInput } from "./auth";
import { ArcaConfigurationError } from "./errors";
import { normalizeCuit, type ArcaCuit } from "./cuit";
import { SoapTransport } from "./soap/transport";
import { childElements, directTextContent, elementLocalName, findChildElement, type Element } from "./xml";

/**
 * WSAA service id for the Constancia de Inscripción web service. Note it is
 * NOT `wsfe`: the certificate must be linked to this service separately in
 * ARCA's "Administrador de Relaciones de Clave Fiscal".
 */
export const PADRON_WSAA_SERVICE = "ws_sr_constancia_inscripcion";

const PADRON_NAMESPACE = "http://a5.soap.ws.server.puc.sr/";

/** Impuesto id for IVA; active in datosRegimenGeneral ⇒ responsable inscripto. */
const IVA_IMPUESTO_ID = "30";

export interface PadronClientOptions {
  /** The caller's CUIT (`cuitRepresentada`), validated with the mod-11 check digit. */
  cuit: ArcaCuit;
  auth: ArcaAuthInput;
  endpoint: string;
  fetch?: typeof globalThis.fetch;
}

/** One `datosRegimenGeneral.regimen` entry (régimen inscripto del contribuyente). */
export interface PadronRegimen {
  id?: number;
  descripcion?: string;
  /** Impuesto the régimen belongs to (30 = IVA, 10/11 = Ganancias). */
  idImpuesto?: number;
  /** Tabla 5.1: "1" = RETENCION, "2" = PERCEPCION, … */
  tipoRegimen?: string;
  /** yyyymm the régimen state started. */
  periodo?: string;
}

/** One `datosGenerales.caracterizacion` entry (SUPA.E_CARACTERIZACION attribute). */
export interface PadronCaracterizacion {
  id?: number;
  descripcion?: string;
  /** Validity period of the caracterización. */
  periodo?: string;
}

export interface PadronPersonaResult {
  found: boolean;
  /** `razonSocial` for juridical persons, "APELLIDO NOMBRE" for individuals. */
  razonSocial?: string;
  /** Fiscal address as "direccion, localidad" (CABA when provincia 0 reports no localidad). */
  address?: string;
  ivaCondition?: "monotributo" | "responsable_inscripto";
  /** e.g. "ACTIVO". */
  estadoClave?: string;
  /**
   * Regímenes the taxpayer is inscribed in. A retention régimen
   * (tipoRegimen "1") is the candidate signal for the RG 5477 "A con
   * leyenda operación sujeta a retención" status.
   */
  regimenes?: PadronRegimen[];
  /** Registry attributes; ARCA's id catalog is not published. */
  caracterizaciones?: PadronCaracterizacion[];
  /** `errorConstancia` detail when the CUIT has no constancia. */
  error?: string;
}

/**
 * Client for the "Consulta a Padrón — Constancia de Inscripción" (A5) service.
 * Unlike WSFE the service is rpc/literal and takes token/sign as plain
 * parameters instead of an `Auth` wrapper, and its WSAA ticket must be issued
 * for {@link PADRON_WSAA_SERVICE}.
 */
export class PadronClient {
  private readonly cuit: number;
  private readonly auth: ArcaAuthInput;
  private readonly transport: SoapTransport;

  constructor(options: PadronClientOptions) {
    this.cuit = normalizeCuit(options.cuit);
    this.auth = options.auth;
    this.transport = new SoapTransport({
      endpoint: options.endpoint,
      namespace: PADRON_NAMESPACE,
      style: "rpc",
      soapAction: () => "",
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  /** Raw XML of the most recent request, for debugging. */
  get lastRequestXml(): string | undefined {
    return this.transport.lastRequestXml;
  }

  /** Raw XML of the most recent response, for debugging. */
  get lastResponseXml(): string | undefined {
    return this.transport.lastResponseXml;
  }

  /** getPersona_v2: looks up a CUIT's registered data in the padrón. */
  getPersona(idPersona: ArcaCuit): Promise<PadronPersonaResult> {
    return Effect.runPromise(this.getPersonaEffect(idPersona));
  }

  getPersonaEffect(idPersona: ArcaCuit) {
    const { cuit, auth, transport } = this;
    return Effect.gen(function* () {
      const ticket = yield* resolveAuthTicketEffect(auth);
      const requestedCuit = yield* Effect.try({
        try: () => normalizeCuit(idPersona),
        catch: (cause) => cause instanceof ArcaConfigurationError
          ? cause
          : new ArcaConfigurationError("Invalid CUIT.", { cause }),
      });
      const personaReturn = yield* transport.invoke(
        "getPersona_v2",
        {
          token: ticket.token,
          sign: ticket.sign,
          cuitRepresentada: cuit,
          idPersona: requestedCuit,
        },
        "personaReturn",
      );
      return parsePersonaReturn(personaReturn);
    });
  }
}

/** Maps a `personaReturn` element to the minimal typed result. */
export function parsePersonaReturn(personaReturn: Element): PadronPersonaResult {
  const datosGenerales = findChildElement(personaReturn, "datosGenerales");

  // No datosGenerales means no constancia; errorConstancia carries the reason.
  if (!datosGenerales) {
    const errorConstancia = findChildElement(personaReturn, "errorConstancia");
    const error = errorConstancia
      ? childElements(errorConstancia)
          .filter((child) => elementLocalName(child) === "error")
          .map((child) => directTextContent(child).trim())
          .filter((text) => text.length > 0)
          .join("; ")
      : "";

    return {
      found: false,
      error: error || "La constancia de inscripción no está disponible para ese CUIT.",
    };
  }

  const result: PadronPersonaResult = { found: true };

  // Juridical persons carry razonSocial; individuals apellido + nombre.
  const razonSocial =
    textOf(datosGenerales, "razonSocial") ??
    [textOf(datosGenerales, "apellido"), textOf(datosGenerales, "nombre")]
      .filter((part) => part !== undefined)
      .join(" ");

  if (razonSocial.length > 0) {
    result.razonSocial = razonSocial;
  }

  const estadoClave = textOf(datosGenerales, "estadoClave");

  if (estadoClave !== undefined) {
    result.estadoClave = estadoClave;
  }

  const domicilio = findChildElement(datosGenerales, "domicilioFiscal");

  if (domicilio) {
    // CABA is reported as provincia id 0 and often without localidad.
    const provincia =
      textOf(domicilio, "idProvincia") === "0" ? "CABA" : textOf(domicilio, "descripcionProvincia");
    const localidad = textOf(domicilio, "localidad") ?? provincia;
    const address = [textOf(domicilio, "direccion"), localidad]
      .filter((part) => part !== undefined)
      .join(", ");

    if (address.length > 0) {
      result.address = address;
    }
  }

  const datosRegimenGeneral = findChildElement(personaReturn, "datosRegimenGeneral");

  if (findChildElement(personaReturn, "datosMonotributo")) {
    result.ivaCondition = "monotributo";
  } else if (hasActiveIva(datosRegimenGeneral)) {
    result.ivaCondition = "responsable_inscripto";
  }

  const caracterizaciones = childElements(datosGenerales)
    .filter((child) => elementLocalName(child) === "caracterizacion")
    .map((child) => {
      const entry: PadronCaracterizacion = {};
      const id = textOf(child, "idCaracterizacion");
      if (id !== undefined) entry.id = Number(id);
      const descripcion = textOf(child, "descripcionCaracterizacion");
      if (descripcion !== undefined) entry.descripcion = descripcion;
      const periodo = textOf(child, "periodo");
      if (periodo !== undefined) entry.periodo = periodo;
      return entry;
    });

  if (caracterizaciones.length > 0) {
    result.caracterizaciones = caracterizaciones;
  }

  const regimenes = datosRegimenGeneral
    ? childElements(datosRegimenGeneral)
        .filter((child) => elementLocalName(child) === "regimen")
        .map((child) => {
          const entry: PadronRegimen = {};
          const id = textOf(child, "idRegimen");
          if (id !== undefined) entry.id = Number(id);
          const descripcion = textOf(child, "descripcionRegimen");
          if (descripcion !== undefined) entry.descripcion = descripcion;
          // The manual spells the tag "IdImpuesto" but siblings use camelCase.
          const idImpuesto = textOf(child, "idImpuesto") ?? textOf(child, "IdImpuesto");
          if (idImpuesto !== undefined) entry.idImpuesto = Number(idImpuesto);
          const tipoRegimen = textOf(child, "tipoRegimen");
          if (tipoRegimen !== undefined) entry.tipoRegimen = tipoRegimen;
          const periodo = textOf(child, "periodo");
          if (periodo !== undefined) entry.periodo = periodo;
          return entry;
        })
    : [];

  if (regimenes.length > 0) {
    result.regimenes = regimenes;
  }

  return result;
}

/**
 * An ACTIVE impuesto 30 (IVA) in the régimen general ⇒ responsable inscripto.
 * The service returns the SUPA state code "AC"; "ACTIVO" is accepted too since
 * older padrón responses spelled it out.
 */
function hasActiveIva(datosRegimenGeneral: Element | undefined): boolean {
  if (!datosRegimenGeneral) {
    return false;
  }

  return childElements(datosRegimenGeneral).some((child) => {
    if (elementLocalName(child) !== "impuesto") return false;
    if (textOf(child, "idImpuesto") !== IVA_IMPUESTO_ID) return false;
    const estado = textOf(child, "estadoImpuesto")?.toUpperCase();
    return estado === "AC" || estado === "ACTIVO";
  });
}

function textOf(parent: Element, localName: string): string | undefined {
  const child = findChildElement(parent, localName);

  if (!child) {
    return undefined;
  }

  const text = directTextContent(child).trim();
  return text.length > 0 ? text : undefined;
}
