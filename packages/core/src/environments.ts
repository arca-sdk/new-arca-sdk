import { ArcaConfigurationError } from "./errors";

export type ArcaEnvironment = "production" | "homologacion";

export interface ArcaEnvironmentEndpoints {
  wsaa: string;
  wsfe: string;
}

export const ARCA_ENDPOINTS: Readonly<Record<ArcaEnvironment, ArcaEnvironmentEndpoints>> = {
  homologacion: {
    wsaa: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms",
    wsfe: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
  },
  production: {
    wsaa: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
    wsfe: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
  },
};

export function resolveArcaEndpoints(environment: ArcaEnvironment): ArcaEnvironmentEndpoints {
  const endpoints = ARCA_ENDPOINTS[environment];

  if (!endpoints) {
    throw new ArcaConfigurationError(`Unsupported ARCA environment: ${String(environment)}`);
  }

  return endpoints;
}
