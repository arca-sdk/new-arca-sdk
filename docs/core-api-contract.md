# @arca-sdk/core — Public API contract

This is the agreed public surface of `packages/core`. The web app (`apps/web`) codes
against exactly this. Do not rename these exports without updating both sides.

## Environments

```ts
export type ArcaEnvironment = "production" | "homologacion";

// Resolved endpoints per environment (defaults, overridable per client):
// WSAA homologacion: https://wsaahomo.afip.gov.ar/ws/services/LoginCms
// WSAA production:   https://wsaa.afip.gov.ar/ws/services/LoginCms
// WSFE homologacion: https://wswhomo.afip.gov.ar/wsfev1/service.asmx
// WSFE production:   https://servicios1.afip.gov.ar/wsfev1/service.asmx
```

## Auth

```ts
export interface ArcaAuthTicket {
  token: string;
  sign: string;
  expirationTime?: Date;
}

export type ArcaAuthProvider = () => Promise<ArcaAuthTicket>;
export type ArcaAuthInput = ArcaAuthTicket | ArcaAuthProvider;
```

## WSAA ticket cache (implemented by consumers, e.g. Convex-backed in the web app)

```ts
export interface WsaaTicketCacheKey {
  environment: ArcaEnvironment;
  service: string;                  // e.g. "wsfe"
  certificateFingerprint: string;   // sha256 hex of the certificate PEM, computed by the SDK
}

export interface CachedWsaaTicket {
  token: string;
  sign: string;
  generationTime: string;           // ISO 8601
  expirationTime: string;           // ISO 8601
}

export interface WsaaTicketCache {
  get(key: WsaaTicketCacheKey): Promise<CachedWsaaTicket | undefined>;
  set(key: WsaaTicketCacheKey, ticket: CachedWsaaTicket): Promise<void>;
}

export function createInMemoryWsaaTicketCache(): WsaaTicketCache;
export function createFileWsaaTicketCache(directory: string): WsaaTicketCache;
```

## WSAA auth provider

```ts
export interface CreateWsaaAuthProviderOptions {
  environment: ArcaEnvironment;
  service: string;                          // "wsfe"
  certificate: string | Buffer;             // PEM
  privateKey: string | Buffer;              // PEM
  privateKeyPassphrase?: string;
  cache?: WsaaTicketCache;                  // in-memory single-flight cache always applies on top
  refreshMarginMs?: number;                 // default 5 * 60_000: refresh this long before expiry
  endpoint?: string;                        // override WSAA endpoint
  fetch?: typeof globalThis.fetch;
}

export function createWsaaAuthProvider(options: CreateWsaaAuthProviderOptions): ArcaAuthProvider;
```

Requirements: single-flight (concurrent calls share one `loginCms` request), checks
in-memory ticket → external cache → performs login; writes back to the cache.

## Client

```ts
export interface CreateArcaClientOptions {
  environment: ArcaEnvironment;
  cuit: number | string;                    // validated with mod-11 check digit
  auth: ArcaAuthInput;
  endpoint?: string;                        // override WSFE endpoint
  fetch?: typeof globalThis.fetch;
}

export function createArcaClient(options: CreateArcaClientOptions): ArcaClient;

export interface ArcaClient {
  wsfe: WsfeClient;
}
```

`WsfeClient` has one typed method per WSFEv1 operation, using official ARCA names
(same request/response typing style as the old SDK: public request types omit `Auth`,
which the client injects; responses are the unwrapped `<Op>Result`):

FECAESolicitar, FECompTotXRequest, FEDummy, FECompUltimoAutorizado, FECompConsultar,
FECAEARegInformativo, FECAEASolicitar, FECAEASinMovimientoConsultar,
FECAEASinMovimientoInformar, FECAEAConsultar, FEParamGetCotizacion,
FEParamGetTiposTributos, FEParamGetTiposMonedas, FEParamGetTiposIva,
FEParamGetTiposOpcional, FEParamGetTiposConcepto, FEParamGetPtosVenta,
FEParamGetTiposCbte, FEParamGetCondicionIvaReceptor, FEParamGetTiposDoc,
FEParamGetTiposPaises, FEParamGetActividades

Convenience aliases: `wsfe.dummy()`, `wsfe.requestCAE(...)` (= FECAESolicitar),
`wsfe.getLastVoucher(...)` (= FECompUltimoAutorizado), `wsfe.consultVoucher(...)`
(= FECompConsultar).

Key request/response types the web app uses (same field names as the WSDL / old SDK):

```ts
export interface FECAESolicitarRequest { FeCAEReq: { FeCabReq: {...}, FeDetReq: {...} } }
export type FECAESolicitarResponse = ...   // FeCabResp, FeDetResp.FECAEDetResponse[], Errors, Events
export type FECompUltimoAutorizadoRequest = { PtoVta: number; CbteTipo: number }
export type FECompUltimoAutorizadoResponse = ... // includes CbteNro
```

## Errors

```ts
export class ArcaSdkError extends Error {}
export class ArcaConfigurationError extends ArcaSdkError {}
export class ArcaAuthError extends ArcaSdkError {}          // WSAA failures (incl. SOAP faults from loginCms)
export class ArcaSoapFaultError extends ArcaSdkError {}     // SOAP Fault from WSFE; carries faultCode/faultString
export class ArcaUnexpectedResponseError extends ArcaSdkError {}
```

Business-level errors (`Errors.Err` in WSFE responses) are NOT thrown; callers inspect
the typed response. `FEDummy` performs no auth.
