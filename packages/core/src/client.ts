import { resolveArcaEndpoints, type ArcaEnvironment } from "./environments";
import { WsfeClient, type WsfeClientOptions } from "./wsfe/client";
import type { ArcaAuthInput } from "./auth";
import type { ArcaCuit } from "./cuit";

export interface CreateArcaClientOptions {
  environment: ArcaEnvironment;
  /** Validated with the mod-11 check digit. */
  cuit: ArcaCuit;
  auth: ArcaAuthInput;
  /** Override the WSFE endpoint. */
  endpoint?: string;
  fetch?: typeof globalThis.fetch;
}

export interface ArcaClient {
  wsfe: WsfeClient;
}

export function createArcaClient(options: CreateArcaClientOptions): ArcaClient {
  const endpoints = resolveArcaEndpoints(options.environment);
  const wsfeOptions: WsfeClientOptions = {
    cuit: options.cuit,
    auth: options.auth,
    endpoint: options.endpoint ?? endpoints.wsfe,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };

  return {
    wsfe: new WsfeClient(wsfeOptions),
  };
}
