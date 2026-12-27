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
// Padrón homologacion: https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5
// Padrón production:   https://aws.arca.gob.ar/sr-padron/webservices/personaServiceA5
```

## Certificate requests

The separate `@arca-sdk/core/certificate` export runs in Node and secure
browser contexts. Each call generates a fresh 2048-bit RSA key and signs a
PKCS#10 request with SHA-256. The caller retains the unencrypted private key.
Only the request goes to ARCA. Issuance and service authorization happen in
the portal.

```ts
export interface CertificateRequest {
  csrPem: string;
  privateKeyPem: string;
}

export function generateCertificateRequest(options: {
  cuit: string | number;
  organization: string;
  alias?: string;
}): Promise<CertificateRequest>;
```

## Auth

```ts
import type * as Effect from "effect/Effect";

export interface ArcaAuthTicket {
  token: string;
  sign: string;
  expirationTime?: Date;
}

export interface ArcaAuthProvider {
  (): Promise<ArcaAuthTicket>;
  readonly ticketEffect?: Effect.Effect<ArcaAuthTicket, ArcaAuthError>;
}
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

WSFE requests follow the WSDL sequence regardless of object insertion order.
CAE and CAEA submissions require a nonempty list of details with
`CondicionIVAReceptorId`. CAEA reports also require `CbteFchHsGen` in
`YYYYMMDDhhmmss` format. Invalid input fails with `ArcaConfigurationError`.
The IVA field remains optional in historical voucher responses.

### Padrón

`PadronClient.getPersona(cuit)` and `getPersonaList(cuits)` use v2 in production
and v3 in homologación. The pool uses `credentials.environment`. Direct clients
can set `PadronClientOptions.environment` for custom endpoints. If omitted,
the SDK uses v2 for the built-in production endpoint and v3 elsewhere.

`getPersonaList` accepts 1–250 CUITs and returns `PadronPersonaResult[]` in
ARCA's response order. The optional `idPersona` identifies both successful
lookups and registry errors. Only v3 results can include `jurisdicciones` and
`actividadesJurisdiccionales` from either tax regime.

### Effect APIs

`wsfe.execute(operation, ...args)` returns a lazy Effect with the matching
WSFE method's response type. It can fail with `ArcaAuthError`,
`ArcaNetworkError`, `ArcaSoapFaultError` or `ArcaUnexpectedResponseError`.
Voucher submissions, `PadronClient.getPersonaEffect(cuit)` and
`getPersonaListEffect(cuits)` can also fail with `ArcaConfigurationError`
for invalid input. `resolveAuthTicketEffect(auth)`
returns an Effect with an `ArcaAuthTicket` success and `ArcaAuthError` failure.
The corresponding Promise methods remain available.
Application-specific errors from custom providers or ticket stores propagate
as defects and retain their identity when the Promise rejects.

`createArcaClientPool(options?)` shares a bounded set of WSAA sessions per
service. Options include `capacity` (default 50), a `fetch` override and
`preconnectWsfe` (default false). With the built-in transport, opting in opens
the next HTTPS connection while `FECompUltimoAutorizado` runs. Only a subsequent
`FECAESolicitar` on the same client and endpoint can use it. The SDK sends
the request after `onAttempt` resolves. Custom transports keep full control.

With preconnection enabled, `pool.prepareWsfe(environment)` starts the first
TLS handshake before the issuer configuration is available. Use the returned
handle's `arca(ownerId, credentials, cache)` for one checkout and call
`discard()` in a `finally` block, including on replays. Only the first client
can use that reservation, and only for a matching last-number lookup at the
endpoint selected by its credentials. The method returns `undefined` when
preconnection is off or a custom `fetch` is supplied.

`pool.arca(ownerId, credentials, cache)` returns an
`ArcaClient`, and `pool.padron(ownerId, credentials, cache)` returns a
`PadronClient`. Each request supplies its own `WsaaTicketCache`.
`ArcaCredentials` contains `environment`, numeric `cuit`, `certificatePem`,
`privateKeyPem` and optional `privateKeyPassphrase`.

## Errors

```ts
export class ArcaSdkError extends Error {}
export class ArcaConfigurationError extends ArcaSdkError {}
export class ArcaAuthError extends ArcaSdkError {}          // WSAA failures (incl. SOAP faults from loginCms)
export class ArcaNetworkError extends ArcaSdkError {}
export class ArcaSoapFaultError extends ArcaSdkError {}     // SOAP Fault from WSFE; carries faultCode/faultString
export class ArcaUnexpectedResponseError extends ArcaSdkError {}
```

Business-level errors (`Errors.Err` in WSFE responses) are NOT thrown; callers inspect
the typed response. `FEDummy` performs no auth.

## Voucher emission

```ts
export function emitVoucher(wsfe, { pointOfSale, voucherType, detail }, { priorAttempt?, onAttempt? }): Promise<VoucherEmission>
export function findAuthorizedVoucher(wsfe, voucher: VoucherIdentity, detail): Promise<VoucherEmission | undefined>
export function lastAuthorizedVoucherNumber(wsfe, pointOfSale, voucherType): Promise<number>
export function underEmissionClaim<Row, T>(store: EmissionClaimStore<Row>, onRecorded, run: (emit: ClaimedEmit) => Promise<T>): Promise<T>
export class ArcaAmbiguousEmissionError extends ArcaSdkError { voucher: VoucherIdentity }
export class ArcaEmissionPendingError extends ArcaSdkError {}
```

The apps never call `FECAESolicitar` directly: `emitVoucher` numbers the voucher and,
when ARCA's answer is missing, reconciles it with `FECompConsultar` instead of
reporting a rejection (a retry would otherwise authorize the sale twice).
`underEmissionClaim` adds the idempotency claim the apps keep in Convex's
`invoiceOperations`, which remembers the requested voucher across retries.

## Subpath exports (browser- and Convex-safe)

Neither subpath imports Node-only modules, and neither does any work at import
time, so both can be used from React code, TanStack Start server functions
and Convex functions alike.

### `@arca-sdk/core/invoice`

Invoice-class rules and money math shared by the apps: `InvoiceClass`,
`VOUCHER_TYPE_BY_CLASS`, `CREDIT_NOTE_TYPE_BY_CLASS`,
`INVOICE_CLASS_BY_VOUCHER_TYPE`, `availableInvoiceClasses`,
`invoiceClassLabel`, `isFacturaAFamily`, `RECEPTOR_CONDITIONS_A`,
`CONSUMIDOR_FINAL`, `DOC_TIPO_*`, `resolveReceptor`; `IVA_RATES`,
`DEFAULT_IVA_RATE_ID`, `ivaRateLabel`, `isValidIvaRateId`,
`computeInvoiceAmounts`; discounts (`ProductDiscount`, `isValidNForM`,
`isValidPack`, `isValidDiscountPercent`, `assertValidProductDiscount`,
`isValidProductDiscount`, `divideHalfEven`, `listLineTotalCents`,
`discountedLineTotalCents`, `globalDiscountLineCents`, `finalLineTotalCents`
— each for a line on its own — and the ticket-level
`discountedLineTotalsCents` / `finalLineTotalsCents`, which pool the NxM and
pack units of lines priced by the same promotion (`DiscountableLine.promotionId`),
`globalDiscountUnits` — the units of each line the whole-ticket discount
reaches: none when the line opts out (`globalDiscountApplies: false`), and
under a promotion that does not stack (`promotionGlobalDiscountApplies:
false`) only those it left at list price —, `cartTotals`,
`discountBreakdown`, `discountLabel`); promotions (`PROMOTION_NAME_MAX_LENGTH`,
`Promotion`, `PromotableProduct`, `AppliedDiscount`, `applyPromotions` — the
one promotion the product belongs to, when it is a discount at its price,
else a legacy own discount); and
`classAAuthorizationHint(invoiceClass, errors)`, which explains the WSFE
error 10000 variant about class-A authorization (the code is shared by the
other issuer validations — `ISSUER_VALIDATION_ERROR_CODE` — so the hint keys
on the message and needs `{ code, msg }` entries).

### `@arca-sdk/core/format`

```ts
formatArs(pesos: number): string;            // "$ 1.234,50"
formatCents(cents: number): string;          // "$ 1.234,50"
parsePriceToCents(input: string): number | undefined; // "1.234,56" | "1234.56" → 123456
centsToPriceInput(cents: number): string;    // 185050 → "1850,50"
formatVoucher(pointOfSale: number, voucherNumber: number): string; // "0001-00000042"
formatYyyymmdd(value: string): string;       // "20260815" → "15/08/2026"
isoDateInBuenosAires(timestamp: number): string;   // "2026-08-15"
yyyymmddInBuenosAires(timestamp: number): string;  // "20260815" (CbteFch)
todayInBuenosAires(): string;
formatTimestamp(timestamp: number): string;  // "15/8/26 10:20", viewer's timezone
```

### `@arca-sdk/core/search`

Typo-tolerant in-memory product search over a compact projection of the
catalog (the POS loads id, barcode, name and price once and rebuilds the
index when its `catalogVersion` changes; a from-scratch TypeScript take on
uFuzzy's ideas, so every rule is tunable in `SearchTuning`):

```ts
createSearchIndex(items, { text, code?, tuning? }): SearchIndex<T>;
//   text: (item) => string | string[]   name, then aliases
//   code: (item) => string | undefined  barcode/SKU: a query equal to the whole
//                                       code (folded like names, "AB-123" = "ab 123")
//                                       hits it; an all-digit query of at least
//                                       tuning.minCodePrefixLength digits (3) also
//                                       matches codes starting with those digits
index.search(query, limit?): T[];                 // every term must match; best first
index.searchWithScores(query, limit?): SearchHit<T>[];
normalizeSearchText(text): string;   // "Azúcar Ñoquis 2,25L" → "azucar noquis 225l"
searchTerms(text): string[];
approximateSubstringEdits(term, text, budget): number; // -1 when over budget
fuzzyPrefilter(term, budget): FuzzyPrefilter;    // bigram bound tried before the alignment
passesPrefilter(prefilter, text): boolean;
DEFAULT_SEARCH_TUNING: SearchTuning;
```

Matching per term, best kind wins: whole word > word prefix > inside a word
(3+ letters) > one edit for 5+ letters, two for 9+ (insert, delete,
substitute, adjacent swap) > the words run together ("cocacola"). Accents
and ñ are folded, words match in any order, and the result order breaks
ties by typed order, position of the first term, the code itself for code
hits (so leading-digit matches list in code order), then name length.
