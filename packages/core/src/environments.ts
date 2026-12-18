import { ArcaConfigurationError } from "./errors";

export type ArcaEnvironment = "production" | "homologacion";

export interface ArcaEnvironmentEndpoints {
  wsaa: string;
  wsfe: string;
  /** Consulta a Padrón — Constancia de Inscripción (personaServiceA5). */
  padron: string;
}

export const ARCA_ENDPOINTS: Readonly<Record<ArcaEnvironment, ArcaEnvironmentEndpoints>> = {
  homologacion: {
    wsaa: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms",
    wsfe: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
    // The AFIP alias serves the same v3 WSDL and resolves where awshomo.arca.gob.ar does not.
    padron: "https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5",
  },
  production: {
    wsaa: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
    wsfe: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
    padron: "https://aws.arca.gob.ar/sr-padron/webservices/personaServiceA5",
  },
};

export function resolveArcaEndpoints(environment: ArcaEnvironment): ArcaEnvironmentEndpoints {
  const endpoints = ARCA_ENDPOINTS[environment];

  if (!endpoints) {
    throw new ArcaConfigurationError(`Unsupported ARCA environment: ${String(environment)}`);
  }

  return endpoints;
}
