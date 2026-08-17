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
    padron: "https://awshomo.arca.gov.ar/sr-padron/webservices/personaServiceA5",
  },
  production: {
    wsaa: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
    wsfe: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
    padron: "https://aws.arca.gov.ar/sr-padron/webservices/personaServiceA5",
  },
};

export function resolveArcaEndpoints(environment: ArcaEnvironment): ArcaEnvironmentEndpoints {
  const endpoints = ARCA_ENDPOINTS[environment];

  if (!endpoints) {
    throw new ArcaConfigurationError(`Unsupported ARCA environment: ${String(environment)}`);
  }

  return endpoints;
}
