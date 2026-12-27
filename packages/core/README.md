# @arca-sdk/core

Type-safe TypeScript SDK for ARCA (ex AFIP, Argentina) with WSAA authentication, WSFEv1 invoicing and Padrón taxpayer lookups.

## Runtime

- Node.js 26+
- ESM-only package
- SOAP transport using static WSDL metadata to order WSFE fields and decode responses
- Runtime dependencies include `effect` for asynchronous operations, `node-forge` for CMS/PKCS#7 signing and `@xmldom/xmldom` for XML parsing.

## Requesting a certificate

The standalone `@arca-sdk/core/certificate` entry point runs on Node.js or
in a secure browser context. It generates a new RSA key and signed PKCS#10
request locally. No account or network access is required.

```ts
import { writeFile } from "node:fs/promises";
import { generateCertificateRequest } from "@arca-sdk/core/certificate";

const { csrPem, privateKeyPem } = await generateCertificateRequest({
  cuit: "20-12345678-6", // Replace with the certificate owner's CUIT.
  organization: "Almacén del Sur", // Owner's name or registered business name.
});

// Use a private directory. Refuse to overwrite an existing key or request.
await writeFile("arca.key", privateKeyPem, { flag: "wx", mode: 0o600 });
await writeFile("arca.csr", csrPem, { flag: "wx", mode: 0o600 });
```

Keep the unencrypted key private. Submit only the CSR to [ARCA](https://www.arca.gob.ar/ws/documentacion/certificados.asp).
In homologación, use the personal CUIT that signs in to WSASS and paste the CSR.
In production, use the certificate holder's CUIT and upload the CSR in
Administración de Certificados Digitales. Authorize `wsfe` and, separately,
`ws_sr_constancia_inscripcion` for Padrón lookups. Pair ARCA's returned
certificate with the key from that exact request. Running the helper again
generates a different key.

## Basic usage

Request a CAE for a Factura C, starting from the last authorized voucher:

```ts
import { readFileSync } from "node:fs";
import {
  createArcaClient,
  createFileWsaaTicketCache,
  createWsaaAuthProvider,
  type ArcaEnvironment,
  type FECAESolicitarRequest,
} from "@arca-sdk/core";

function todayYYYYMMDD(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}${month}${day}`;
}

const environment: ArcaEnvironment = "homologacion";
const cuit = 20123456786;

const client = createArcaClient({
  environment,
  cuit, // validated with the mod-11 check digit
  auth: createWsaaAuthProvider({
    environment,
    service: "wsfe",
    certificate: readFileSync("./certs/certificate.crt", "utf8"),
    privateKey: readFileSync("./certs/private.key", "utf8"),
    cache: createFileWsaaTicketCache("./.arca-cache"),
  }),
});

const pointOfSale = 3;
const voucherType = 11; // 11 = Factura C

const lastVoucher = await client.wsfe.FECompUltimoAutorizado({
  PtoVta: pointOfSale,
  CbteTipo: voucherType,
});

const nextVoucherNumber = lastVoucher.CbteNro + 1;

const request: FECAESolicitarRequest = {
  FeCAEReq: {
    FeCabReq: {
      CantReg: 1,
      PtoVta: pointOfSale,
      CbteTipo: voucherType,
    },
    FeDetReq: {
      FECAEDetRequest: [
        {
          Concepto: 1, // Productos
          DocTipo: 99, // Consumidor Final
          DocNro: 0,

          CbteDesde: nextVoucherNumber,
          CbteHasta: nextVoucherNumber,
          CbteFch: todayYYYYMMDD(),

          ImpTotal: 100,
          ImpTotConc: 0,
          ImpNeto: 100,
          ImpOpEx: 0,
          ImpTrib: 0,
          ImpIVA: 0,

          MonId: "PES",
          MonCotiz: 1,

          CondicionIVAReceptorId: 5, // Consumidor Final
        },
      ],
    },
  },
};

const response = await client.wsfe.FECAESolicitar(request);

if (response.Errors?.Err?.length) {
  console.error("ARCA rejected the invoice:", response.Errors.Err);
  process.exit(1);
}

const detail = response.FeDetResp?.FECAEDetResponse?.[0];

console.log("Invoice created:", {
  voucherNumber: nextVoucherNumber,
  result: detail?.Resultado,
  cae: detail?.CAE,
  caeExpirationDate: detail?.CAEFchVto,
  observations: detail?.Observaciones?.Obs,
});
```

## Composing calls with Effect

All 22 WSFE operations have a Promise method and a lazy Effect form.
Pass the operation name to `wsfe.execute` followed by the same arguments you
would give the method. The operation determines the request and response types.

```ts
import * as Effect from "effect/Effect";

const check = client.wsfe.execute("FEDummy").pipe(
  Effect.map((result) => result.AppServer ?? "unknown"),
  Effect.catchTags({ ArcaNetworkError: () => Effect.succeed("offline") }),
);

const appServer = await Effect.runPromise(check);
```

`resolveAuthTicketEffect(auth)`, `padron.getPersonaEffect(cuit)` and
`padron.getPersonaListEffect(cuits)` also compose
with `yield*`. SDK failures carry a `_tag` and keep their `Error` class. Custom
Promise providers can reject with `ArcaAuthError` to signal an authentication
failure. Other thrown values from application callbacks propagate as defects
and retain their identity when a Promise rejects.

Interrupting a request signals the underlying HTTP client. ARCA may have
already received it. For invoice issuance, use the reconciliation and
idempotency helpers in [Emitting a voucher safely](#emitting-a-voucher-safely)
before attempting another authorization.

## Environments

| Environment | WSAA | WSFE |
| --- | --- | --- |
| `homologacion` | `https://wsaahomo.afip.gov.ar/ws/services/LoginCms` | `https://wswhomo.afip.gov.ar/wsfev1/service.asmx` |
| `production` | `https://wsaa.afip.gov.ar/ws/services/LoginCms` | `https://servicios1.afip.gov.ar/wsfev1/service.asmx` |

Both `createArcaClient` and `createWsaaAuthProvider` accept an `endpoint` override and an injectable `fetch` implementation (useful for tests and proxies).

## TLS compatibility with ARCA servers

ARCA's servers (notably production `servicios1.afip.gov.ar`) still negotiate DHE
key exchange with a 1024-bit key, which OpenSSL 3 (Node.js >= 17) rejects with
`ERR_SSL_DH_KEY_TOO_SMALL` ("dh key too small") — surfacing as a generic
`fetch failed` with native fetch.

The SDK handles this automatically: when no `fetch` is injected, SOAP calls go
through `createArcaFetch()`, a fetch-compatible client built on `node:https`
that offers an ECDHE-only cipher list (`ARCA_COMPATIBLE_TLS_CIPHERS`), so the
weak DH exchange is never negotiated and no `--tls-cipher-list` Node flag is
needed. To customize:

```ts
import { createArcaFetch } from "@arca-sdk/core";

const client = createArcaClient({
  // ...
  fetch: createArcaFetch({ ciphers: "ECDHE-RSA-AES256-GCM-SHA384" }),
});
```

## Authentication model

The SDK injects `Auth` (Token/Sign/Cuit) automatically into authenticated WSFE calls. `FEDummy` performs no auth.

### WSAA certificate authentication

```ts
const auth = createWsaaAuthProvider({
  environment: "homologacion",
  service: "wsfe",
  certificate: readFileSync("./certs/certificate.crt", "utf8"),
  privateKey: readFileSync("./certs/private.key", "utf8"),
  // privateKeyPassphrase: "...",           // if the key is encrypted
  cache: createFileWsaaTicketCache("./.arca-cache"),
  // refreshMarginMs: 5 * 60_000,           // refresh this long before expiry (default)
});

const ticket = await auth(); // { token, sign, expirationTime }
```

The provider behavior:

- **Single-flight**: concurrent callers share one in-flight `loginCms` request.
- **Check order**: in-memory ticket, then the external `cache`, then `loginCms`; fresh tickets are written through to the cache.
- WSAA rejects a second login while a TA is still valid ("El CEE ya posee un TA valido"), so on login failure the external cache is re-checked before the error is thrown. Sharing a cache (e.g. `createFileWsaaTicketCache`, or your own `WsaaTicketCache` backed by a database) across processes avoids losing TAs.

Cache keys are `{ environment, service, certificateFingerprint }`, where the fingerprint is the sha256 hex of the certificate PEM (see `computeCertificateFingerprint`). Cached tickets store `token`, `sign`, `generationTime` and `expirationTime` as ISO 8601 strings, so any JSON-capable store can implement `WsaaTicketCache`.

### External token/sign provider

```ts
const client = createArcaClient({
  environment: "homologacion",
  cuit: 20123456786,
  auth: async () => ({
    token: "...",
    sign: "...",
    expirationTime: new Date("2026-05-30T00:00:00Z"),
  }),
});
```

### Sharing tickets across server requests

Create one `createArcaClientPool()` per server application. For each request,
call `pool.arca(ownerId, credentials, cache)` or
`pool.padron(ownerId, credentials, cache)` with the authenticated tenant ID,
an `ArcaCredentials` value, and a ticket store scoped to that request.
Each service keeps up to 50 credential sets by default. A change of owner,
environment, CUIT, certificate, key or passphrase starts a separate session.
Overlapping calls for the same credentials share the first request's WSAA
refresh. Each client has its own SOAP debugging fields.

## Padrón

The certificate needs a separate authorization for `ws_sr_constancia_inscripcion`.
The pool selects the SOAP operations from `credentials.environment`.
Production uses `getPersona_v2` and `getPersonaList_v2`. Homologación uses
`getPersona_v3` and `getPersonaList_v3`. [ARCA plans to introduce v3 in production in February 2027](https://www.arca.gob.ar/ws/documentacion/catalogo.asp).
The SDK does not switch versions automatically on that date.

```ts
const padron = pool.padron(ownerId, credentials, cache);
const persona = await padron.getPersona("30-00000000-7");
const results = await padron.getPersonaList([30_000_000_007, 20_123_456_786]);
for (const result of results) {
  console.log(result.idPersona, result.found ? result.razonSocial : result.error);
}
```

When constructing `PadronClient` directly, pass `environment` for a custom
endpoint. Without it, the SDK uses v2 for the built-in production endpoint
and v3 elsewhere.

Pass 1 to 250 CUITs per list request. Match results by `idPersona` when
present, since results follow ARCA's response order. A v3 result can include
`jurisdicciones` and `actividadesJurisdiccionales`, with the originating
`regimen` (`general` or `monotributo`). Periods stay as strings.
See the [Padrón v4.2 manual](https://www.arca.gob.ar/ws/WSCI/Manual-Constancia-inscripcion.pdf).

## Implemented WSFEv1 operations

All operations from the WSFEv1 WSDL, with official ARCA names: `FECAESolicitar`, `FECompTotXRequest`, `FEDummy`, `FECompUltimoAutorizado`, `FECompConsultar`, `FECAEARegInformativo`, `FECAEASolicitar`, `FECAEASinMovimientoConsultar`, `FECAEASinMovimientoInformar`, `FECAEAConsultar`, `FEParamGetCotizacion`, `FEParamGetTiposTributos`, `FEParamGetTiposMonedas`, `FEParamGetTiposIva`, `FEParamGetTiposOpcional`, `FEParamGetTiposConcepto`, `FEParamGetPtosVenta`, `FEParamGetTiposCbte`, `FEParamGetCondicionIvaReceptor`, `FEParamGetTiposDoc`, `FEParamGetTiposPaises`, `FEParamGetActividades`.

Convenience aliases: `client.wsfe.dummy()`, `client.wsfe.requestCAE(...)`, `client.wsfe.getLastVoucher(...)`, `client.wsfe.consultVoucher(...)`.

### Required voucher fields

For [WSFEv1 manual v4.8](https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf),
send at least one detail per CAE request or CAEA report. Each detail needs
`CondicionIVAReceptorId`, a positive integer of up to two digits. Use
`FEParamGetCondicionIvaReceptor({ ClaseCmp: "B" })` for the permitted IDs
for that class. Historical `FECompConsultar` responses may omit the field.

For contingency reporting with `FECAEARegInformativo`, also supply the
actual generation date and time as `CbteFchHsGen` (14 digits in
`YYYYMMDDhhmmss` format). The SDK checks these fields before authentication
and raises `ArcaConfigurationError` on invalid input. ARCA checks class
eligibility and point-of-sale registration.

## Emitting a voucher safely

`FECAESolicitar` can authorize a voucher and still fail to tell you: the response gets lost, arrives unreadable, or comes back without a result. Treating that as a rejection and asking again takes the next number and authorizes the same sale twice. `emitVoucher` follows the manual's "operatoria con errores de comunicación" instead:

```ts
import { ArcaAmbiguousEmissionError, emitVoucher } from "@arca-sdk/core";

const emission = await emitVoucher(client.wsfe, {
  pointOfSale: 3,
  voucherType: 11,
  detail: {
    Concepto: 1, DocTipo: 99, DocNro: 0, CondicionIVAReceptorId: 5,
    ImpTotal: 1210, ImpTotConc: 0, ImpNeto: 1210, ImpOpEx: 0, ImpTrib: 0, ImpIVA: 0,
    MonId: "PES", MonCotiz: 1,
  },
});
// emission.status: "approved" | "rejected"; emission.voucher, cae, caeExpiration, errors, observations
```

It numbers the voucher after `FECompUltimoAutorizado`, requests the CAE, and when the answer is missing looks the voucher up with `FECompConsultar` (matching receiver, total and credited voucher, since another terminal may own the number). If ARCA holds it, it is returned as approved (`reconciled: true`). If the outcome cannot be established it throws `ArcaAmbiguousEmissionError` carrying the `voucher` that was requested: persist it (the `onAttempt` hook hands it over before anything is sent) and pass it back as `priorAttempt` on the retry, which reconciles it before asking for another number.

`underEmissionClaim(store, onRecorded, run, messages?)` wraps that in an idempotency claim kept wherever you like (`EmissionClaimStore`: `claim`, `noteAttempt`, `release`, and optionally `isRecordedElsewhere`): concurrent requests for the same operation id are refused (`ArcaEmissionPendingError`), recorded vouchers are replayed, and unresolved attempts are handed to `emitVoucher` as `priorAttempt`. Every claim carries a `token`; a store that lets an abandoned claim be taken over must refuse `noteAttempt` from the previous holder, so a request that stalled and woke up sends nothing. A voucher found at ARCA is only adopted if `isRecordedElsewhere` says no other operation holds it — ARCA reports just the receiver and the total, and two sales of the same amount look alike.

## Errors

- `ArcaSdkError` — base class.
- `ArcaConfigurationError` — invalid configuration (bad CUIT, unknown environment, ...).
- `ArcaAuthError` — WSAA failures, including SOAP faults from `loginCms`.
- `ArcaNetworkError` — a failure to reach ARCA or read its response.
- `ArcaSoapFaultError` — SOAP fault from WSFE; carries `faultCode` / `faultString`.
- `ArcaUnexpectedResponseError` — non-XML or malformed responses; carries `status` and a `responseSnippet` of the raw body.
- `ArcaAmbiguousEmissionError` — `emitVoucher` could not establish whether ARCA authorized the `voucher` it carries.
- `ArcaEmissionPendingError` — `underEmissionClaim` found the operation id claimed by a request that may still be running.

**Business-level errors are not thrown**: `Errors.Err`, `Observaciones` and `Events` come back in the typed responses so callers can inspect the complete service response. Dates such as `CbteFch` and `CAEFchVto` are kept as the `yyyymmdd` strings ARCA returns.

For debugging, `client.wsfe.lastRequestXml` and `client.wsfe.lastResponseXml` expose the raw XML of the most recent call.

## Development

```sh
pnpm --filter @arca-sdk/core check   # typecheck
pnpm --filter @arca-sdk/core test    # vitest (offline, mocked fetch)
pnpm --filter @arca-sdk/core build   # vite lib build (ESM) + d.ts
```

`src/wsfe/metadata.generated.ts` is generated from `wsdl/wsfev1.homo.wsdl` by `pnpm --filter @arca-sdk/core generate:metadata` and checked in; regenerate it if the WSDL snapshot changes.
