# ARCA (ex-AFIP) WSFEv1 — Technical Reference / Referencia Técnica
This guide covers WSFEv1 under RG 4291. It follows
[ARCA’s v4.8 manual](https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf)
dated 1 December 2026.
The SDK orders request fields by the WSDL sequence. ARCA also enforces
business rules on fields the XML schema marks optional.

---

## 1. Overview / Descripción general

WSFEv1 ("wsfe") is a SOAP web service (`.asmx`, SOAP 1.1 and 1.2) for authorizing
electronic invoices. Two emission modes:

- **CAE** (Código de Autorización Electrónico): request authorization *per invoice
  (or batch)* via `FECAESolicitar` before delivering the invoice.
- **CAEA** (CAE Anticipado): obtain a contingency code per quincena
  (`FECAEASolicitar`), stamp invoices offline, then report them with
  `FECAEARegInformativo`.

XML namespace of all operations: `http://ar.gov.afip.dif.FEV1/`.

### Endpoints (Homologación vs Producción)
- Homologación (testing): `https://wswhomo.afip.gov.ar/wsfev1/service.asmx`
  (WSDL: `...service.asmx?WSDL`; each op: `...service.asmx?op=<Method>`)
- Producción: `https://servicios1.afip.gov.ar/wsfev1/service.asmx`
- WSAA homologación: `https://wsaahomo.afip.gov.ar/ws/services/LoginCms`
- WSAA producción: `https://wsaa.afip.gov.ar/ws/services/LoginCms`

Testing guidance (from manual): work first in homologación; obtain a testing
X.509 certificate (autoservicio WSASS), associate it to service id **`wsfe`**,
and use `FEDummy` to verify infrastructure (AppServer/DbServer/AuthServer = "OK").
All request/response examples in the manual are against homologación. Production
is identical except for the host.

### Authentication — Auth header (Token/Sign/Cuit)
Every business method takes an `Auth` element (all three fields **required**):

| Field | Type | Detail |
|---|---|---|
| Token | String | Token returned by WSAA (Ticket de Acceso for service `wsfe`) |
| Sign  | String | Sign returned by WSAA |
| Cuit  | Long(11) | CUIT of the emitting/represented taxpayer |

The TA (token+sign) is obtained by sending a CMS-signed LoginTicketRequest to
WSAA; reuse it until expiry. Errors 600/601 are auth-level failures, e.g.
`600: ValidacionDeToken: No apareció CUIT en lista de relaciones: <cuit>` (the
Auth.Cuit is not among the CUITs the token authorizes). `10000`: emitter CUIT
must be registered and active in ARCA's databases.

### CAE flow (FECAESolicitar)
1. Get TA from WSAA for `wsfe`.
2. `FECompUltimoAutorizado(PtoVta, CbteTipo)` → last authorized number; next
   invoice must be exactly last+1 (numeric AND date correlativity is enforced).
3. Build `FeCAEReq` (header + 1..N detail records, max per request from
   `FECompTotXRequest`, typically 250; **FCE MiPyME: only 1 per request**).
4. Call `FECAESolicitar`. Per-invoice `Resultado`: `A`=Aprobado, `R`=Rechazado;
   request-level `Resultado`: `A`/`R`/`P` (parcial). Approved invoices return
   `CAE` (14 digits) + `CAEFchVto` (CAE due date, yyyymmdd).
5. Excluding validations failed → rejection (`Errors`/`Observaciones` explain);
   non-excluding validations failed → **approved with Observaciones**.
6. On timeout/communication failure: re-query with `FECompConsultar` (by
   CbteTipo/PtoVta/CbteNro) to learn whether the invoice was already authorized
   (re-sending an already-authorized number yields a correlativity error).
   `emitVoucher` in `@arca-sdk/core` implements this.

Batch semantics: if invoice k in a batch is rejected, all subsequent invoices in
the request are rejected/"not processed" too (correlativity), → fix and resend
from the failed one. (Manual: "Operatoria ante errores", Resultado A/R/P.)

---

## 2. SOAP Operations / Operaciones

All responses share the wrapper pattern: `<X>Result` containing business payload
plus optional `Errors { Err { Code:int, Msg:string }* }` and
`Events { Evt { Code:int, Msg:string }* }` (events are informational).
All dates are strings `yyyymmdd` unless noted; `FchProceso` is `yyyymmddhhmiss`.
S = required (obligatorio), N = optional.

### 2.1 FECAESolicitar — request CAE for 1..N invoices
Request: `Auth` + `FeCAEReq { FeCabReq, FeDetReq: FECAEDetRequest[] }`

**FeCabReq** (header — all S):
| Field | Type | Detail |
|---|---|---|
| CantReg | Int(4) | Number of detail records (1..9998); must equal detail count |
| PtoVta  | Int(5) | Point of sale (1..99998); all records same PtoVta |
| CbteTipo| Int(3) | Invoice type; all records same type |

**FECAEDetRequest** (detail — identical shape for CAEA's FECAEADetRequest,
which adds mandatory `CAEA` and `CbteFchHsGen`):
| Field | Type | Req | Detail |
|---|---|---|---|
| Concepto | Int(2) | S | 1=Productos, 2=Servicios, 3=Productos y Servicios |
| DocTipo | Int(2) | S | Receiver doc type (see §3.3) |
| DocNro | Long(11) | S | Receiver doc number |
| CbteDesde | Long(8) | S | First invoice number of range (1..99999999) |
| CbteHasta | Long(8) | S | Last invoice number of range (>= CbteDesde) |
| CbteFch | String(8) | N | Invoice date yyyymmdd. Concepto=1: within ±5 days of today (CAEA reg.: up to +5 days after generation, not past the presentation month). Concepto=2/3: within ±10 days. Empty → date of process. |
| ImpTotal | Double(13+2) | S | Total. Must equal ImpTotConc+ImpNeto+ImpOpEx+ImpTrib+ImpIVA |
| ImpTotConc | Double(13+2) | S | Neto NO gravado. >=0, <= ImpTotal. **Must be 0 for tipo C** |
| ImpNeto | Double(13+2) | S | Neto gravado. >=0. For tipo C = SubTotal |
| ImpOpEx | Double(13+2) | S | Exento. >=0. **Must be 0 for tipo C** |
| ImpIVA | Double(13+2) | S | Sum of Iva[].Importe. **Must be 0 for tipo C** |
| ImpTrib | Double(13+2) | S | Sum of Tributos[].Importe. >=0 |
| FchServDesde | String(8) | N* | Service period start. **Required iff Concepto ∈ {2,3}**; must not be sent for Concepto 1 |
| FchServHasta | String(8) | N* | Service period end. Required iff Concepto ∈ {2,3}; >= FchServDesde |
| FchVtoPago | String(8) | N* | Payment due date. Required iff Concepto ∈ {2,3} (and for FCE facturas); >= CbteFch |
| MonId | String(3) | S | Currency id (FEParamGetTiposMonedas). `PES` = pesos |
| MonCotiz | Double(4+6) | S* | FX rate. **Must be 1 for PES**; >0 otherwise. Optional only if CanMisMonExt=S, doc is a factura and the currency has Banco Nación quotation. Cannot exceed official quote +1 (obs 821) |
| CanMisMonExt | String(1) | N | 'S'/'N' — settled in the same foreign currency. Omit for PES or send N (10241/822) |
| CondicionIVAReceptorId | Int(2) | S (RG 5616) | Receiver's IVA condition (§3.6). Every detail requires this field (10246 for CAE, 826 for CAEA). |
| CbtesAsoc | CbteAsoc[] | N | Associated invoices: { Tipo:Int(3) S, PtoVta:Int(5) S, Nro:Long(8) S, Cuit:Long(11) N, CbteFch:String(8) N } |
| Tributos | Tributo[] | N* | { Id:short S (FEParamGetTiposTributos; Desc required if Id=99), Desc:String(80) N, BaseImp:Double(13+2) S, Alic:Double(3+2) S, Importe:Double(13+2) S }. Required iff ImpTrib>0; forbidden if ImpTrib=0 (1423) |
| Iva | AlicIva[] | N* | { Id:short S (FEParamGetTiposIva), BaseImp:Double(13+2) S, Importe:Double(13+2) S }. Required iff ImpIVA>0; if ImpIVA=0 only Id=3 (0%) may appear (715). **Forbidden for tipo C (1443)**. Id must not repeat — totalize per alícuota (1003) |
| Opcionales | Opcional[] | N | { Id:String(4) S, Valor:String(250) S } — Check eligibility for each regime and voucher type (§3.8, 10068/1426) |
| Compradores | Comprador[] | N | { DocTipo, DocNro, Porcentaje } — multiple buyers (not allowed in CAEA reg. informativo, 1432) |
| PeriodoAsoc | Periodo | N | { FchDesde:String(8) S, FchHasta:String(8) S } — for débito/crédito notes without CbtesAsoc (1491/1492): required for ND/NC (either this or CbtesAsoc); forbidden for facturas |
| Actividades | Actividad[] | N | { Id:Long(6) } per FEParamGetActividades (regímenes cárnico/harinero/tabaco) |

Response: `FeCabResp { Cuit, PtoVta, CbteTipo, FchProceso(14), CantReg,
Resultado(A/R/P), Reproceso(S/N) }` +
`FeDetResp: FECAEDetResponse[] { Concepto, DocTipo, DocNro, CbteDesde,
CbteHasta, CbteFch, Resultado(A/R), CAE:String(14), CAEFchVto:String(8),
Observaciones { Obs { Code:Int(5), Msg:String(255) }* } }` + Errors + Events.

### 2.2 FECompUltimoAutorizado — last authorized invoice number
Req: Auth + `PtoVta:int` (S) + `CbteTipo:int` (S).
Resp: `{ PtoVta:Int(5), CbteTipo:Int(3), CbteNro:Long(8) }`.
Errors: 11000 PtoVta must be 1..99998; 11001 CbteTipo must be enabled
(FEParamGetTiposCbte); 11002 PtoVta must be enabled (FEParamGetPtosVenta).

### 2.3 FECompConsultar — query an issued invoice
Req: Auth + `FeCompConsReq { CbteTipo:int S, CbteNro:long S, PtoVta:int S }`.
Resp `ResultGet`: all FECAEDetRequest fields as issued, plus:
`Resultado`, `CodAutorizacion:string` (CAE or CAEA), `EmisionTipo` ("CAE"|"CAEA"),
`FchVto` (CAE due date, or CAEA vigencia-hasta), `FchProceso`, `Observaciones`,
`PtoVta`, `CbteTipo`. Use for idempotent recovery after timeouts.
Errors: 10200 PtoVta missing/invalid; 10201 CbteTipo missing/invalid;
10104 PtoVta not registered; 10202 CbteNro missing/invalid.

### 2.4 FECompTotXRequest — max records per request
Req: Auth only. Resp: `RegXReq:Int(4)` — max detail records for
FECAESolicitar / FECAEARegInformativo (FCE: 1 per request regardless).

### 2.5 FEDummy — infrastructure ping
No params (no Auth). Resp: `AppServer, DbServer, AuthServer : String(2)` ("OK").

### 2.6 CAEA methods
RG 5782 restricts CAEA to contingencies. The point of sale must share its
address with an active CAE or new-generation fiscal controller point of sale.
ARCA checks that registration (15016, 15017).

- **FECAEASolicitar**(Auth, Periodo:int(6) yyyymm, Orden:short 1|2) →
  `{ CAEA:String(14), Periodo, Orden, FchVigDesde, FchVigHasta,
  FchTopeInf (deadline to report linked invoices), FchProceso, Observaciones }`.
  Request window: from 5 calendar days before the quincena starts until its last
  day (15006). The issuer needs an active CAEA point of sale (15003).
  Supply Periodo as AAAAMM (15004) and Orden as 1 or 2 (15005).
  15008 CAEA already granted for same periodo/orden; 15009 domicilio issues;
  15010 CUIT must be inscripta in 20-MONOTRIBUTO, 30-IVA or 32-IVA EXENTO;
  15011 must have a declared economic activity; 15012 must be empadronado in the
  electronic invoicing regime. Observation 15014 covers missing reports for
  two consecutive or four nonconsecutive periods. 15015 concerns registration
  of the electronic fiscal address. 15018 reminds issuers to report the time
  of generation.
- **FECAEAConsultar**(Auth, Periodo, Orden) → same ResultGet as above.
  Errors 15004/15005.
- **FECAEARegInformativo**(Auth, FeCAEARegInfReq{FeCabReq, FeDetReq:
  FECAEADetRequest[]}) — report invoices issued under a CAEA. Same detail as
  FECAEDetRequest + `CAEA:String(14)` (S) + `CbteFchHsGen:String(14)`
  (required for every detail, 1440/1441). Use the original generation time
  in `YYYYMMDDhhmmss` format, even when reporting later.
  Response mirrors FECAESolicitar (FeCabResp + FECAEADetResponse[] with
  Resultado + CAEA + Observaciones).
- **FECAEASinMovimientoInformar**(Auth, PtoVta:int, CAEA:string) → declare a
  CAEA unused for a PtoVta. Resp: `{ CAEA, FchProceso, Resultado, PtoVta }`.
  Errors: 1200 code must be a CAEA; 1201 CAEA must belong to Auth.Cuit;
  1202 CAEA/PtoVta must not have reported invoices; 1203 send date must be after
  CAEA vigencia start; 1204 PtoVta must be CAEA-enabled; 1205 PtoVta active
  during CAEA vigencia; 1206 PtoVta 1..99998; 1207 CAEA valid format;
  1209 already notified.
- **FECAEASinMovimientoConsultar**(Auth, CAEA:string, PtoVta:int) →
  `{ CAEA, FchProceso, PtoVta }[]`. Errors: 10100 CAEA missing/bad format;
  10101 PtoVta missing/invalid; 10102 CAEA not registered as sin movimiento;
  10105 the PtoVta has reported invoices.

### 2.7 FEParamGet* — reference-table methods (all take Auth only unless noted)
Common item shape: `{ Id, Desc:String(250), FchDesde:String(8), FchHasta:String(8) }`
(FchHasta "NULL"/absent = still valid).
- **FEParamGetTiposCbte** → CbteTipo[] (Id:Int(3))
- **FEParamGetTiposConcepto** → ConceptoTipo[] (Id:Int(2))
- **FEParamGetTiposDoc** → DocTipo[] (Id:Int(2))
- **FEParamGetTiposIva** → IvaTipo[] (Id:Int(2))
- **FEParamGetTiposMonedas** → Moneda[] (Id:String(3))
- **FEParamGetTiposOpcional** → OpcionalTipo[] (Id:String(4))
- **FEParamGetTiposTributos** → TributoTipo[] (Id:Int(2))
- **FEParamGetPtosVenta** → PtoVenta[] { Nro:Int(5), EmisionTipo:String(8)
  (CAE|CAEA), Bloqueado:String(1) S/N, FchBaja:String(8) }.
  In production, the mode can include a tax regime, e.g. `CAE - Monotributo`.
  Compare the trimmed mode before the hyphen so CAEA stays distinct. An
  absent deactivation date can arrive as the literal `NULL`. In homologación,
  error 602 alone can indicate an empty point-of-sale list. In a live test
  WSFE returned 602 for the list and authorized a test invoice at point
  00001. Allow manual test entry when ARCA returns no rows in homologación.
  Keep production and explicitly blocked points subject to the CAE filter.
- **FEParamGetCotizacion**(Auth, MonId:string S, FchCotiz:string N) →
  `{ MonId:String(3), MonCotiz:Double(4+6), FchCotiz:String(8) }` (customs DB,
  indicative). Errors: 12000 MonId not enabled; 12001 MonId required;
  12002 FchCotiz invalid yyyymmdd.
- **FEParamGetTiposPaises** → PaisTipo[] { Id:Int(3), Desc }
- **FEParamGetActividades** → ActividadesTipo[] { Id:Long, Orden:Short(3),
  Desc:String(180) } — emitter's registered activities.
- **FEParamGetCondicionIvaReceptor**(Auth, ClaseCmp:string N — "A", "ALEY"
  (A con leyenda "operación sujeta a retención"), "B", "C" or 49 Bienes
  Usados; omitted = all) → CondicionIvaReceptor[]
  { Id:Int(3), Desc:String(250), Cmp_Clase:String(5) }.
  Error 10244: ClaseCmp must be A, ALEY, B, C or 49.

---

## 3. Parameter tables / Tablas de parámetros (id → meaning)

### 3.1 Tipos de comprobante (CbteTipo) — from validation 700/10004 list
| Id | Descripción |
|---|---|
| 1 | Factura A |
| 2 | Nota de Débito A |
| 3 | Nota de Crédito A |
| 4 | Recibo A |
| 6 | Factura B |
| 7 | Nota de Débito B |
| 8 | Nota de Crédito B |
| 9 | Recibo B |
| 11 | Factura C |
| 12 | Nota de Débito C |
| 13 | Nota de Crédito C |
| 15 | Recibo C |
| 51 | Factura "A con leyenda operación sujeta a retención" (RG 5477; ids formerly Factura M) |
| 52 | Nota de Débito "A con leyenda operación sujeta a retención" |
| 53 | Nota de Crédito "A con leyenda operación sujeta a retención" |
| 54 | Recibo "A con leyenda operación sujeta a retención" |
| 201/202/203 | Factura / ND / NC de Crédito electrónica MiPyMEs (FCE) A |
| 206/207/208 | Factura / ND / NC FCE B |
| 211/212/213 | Factura / ND / NC FCE C |

Associated-document types referenced in FCE/activity rules (not authorized via
this WS): 91 Remito R, 88 Remito Electrónico Tabaco Acondicionado, 993/994
Remito Electrónico Harinero (Automotor/Ferroviario), 995 Remito Electrónico
Cárnico, 988/990/991/996/997 other remito/turismo docs.

### 3.2 Conceptos
| Id | Descripción |
|---|---|
| 1 | Productos |
| 2 | Servicios |
| 3 | Productos y Servicios |

### 3.3 Tipos de documento (DocTipo) — FEParamGetTiposDoc
| Id | Descripción |
|---|---|
| 31 | Fondo Común de Inversiones CNV for financial institutions. Up to four digits, IVA condition 15 (10270–10272). |
| 80 | CUIT |
| 86 | CUIL |
| 87 | CDI |
| 89 | LE (Libreta de Enrolamiento) |
| 90 | LC (Libreta Cívica) |
| 94 | Pasaporte |
| 96 | DNI |
| 99 | Sin identificar / venta global diaria (Consumidor Final) |
Special DocNro: `23000000000` = "No Categorizado" (not allowed for FCE, 1475).

### 3.4 Alícuotas de IVA (Iva.AlicIva.Id) — FEParamGetTiposIva
| Id | Alícuota |
|---|---|
| 3 | 0% |
| 4 | 10.5% |
| 5 | 21% |
| 6 | 27% |
| 8 | 5% |
| 9 | 2.5% |
(3/4/5/6 appear explicitly in the manual's examples; 8 and 9 are the standard
current table — always confirm at runtime via FEParamGetTiposIva.)

### 3.5 Monedas (MonId) — FEParamGetTiposMonedas
String(3) codes; `PES` = Pesos Argentinos (MonCotiz must be 1). Others (e.g.
`DOL` US dollar, `060` Euro, etc.) must be fetched from the service; MonCotiz
must be > 0 and, if provided, must not exceed the official (Banco Nación)
quotation + 1 (obs 821). `FEParamGetCotizacion` gives the reference rate.

### 3.6 Condición frente al IVA del receptor (CondicionIVAReceptorId) — Anexo
Valid ids and which invoice class each is allowed for (A/ALEY, B, C,
49 = Comprobante de Compra de Bienes Usados):
| Código | Descripción | A/ALEY | B | C | 49 |
|---|---|---|---|---|---|
| 1 | IVA Responsable Inscripto | X | | X | |
| 4 | IVA Sujeto Exento | | X | X | |
| 5 | Consumidor Final | | X | X | X |
| 6 | Responsable Monotributo | X | | X | |
| 7 | Sujeto No Categorizado | | X | X | |
| 8 | Proveedor del Exterior | | X | X | |
| 9 | Cliente del Exterior | | X | X | |
| 10 | IVA Liberado – Ley N° 19.640 | | X | X | |
| 13 | Monotributista Social | X | | X | |
| 15 | IVA No Alcanzado | | X | X | |
| 16 | Monotributo Trabajador Independiente Promovido | X | | X | |

### 3.7 Tipos de tributos (Tributo.Id) — FEParamGetTiposTributos
| Id | Descripción |
|---|---|
| 1 | Impuestos nacionales |
| 2 | Impuestos provinciales (e.g. IIBB) |
| 3 | Impuestos municipales |
| 4 | Impuestos internos |
| 13 | Percepción de IVA No Categorizado |
| 99 | Otro (Desc obligatoria, 908) |
(2 and 99 appear in manual examples; fetch current list at runtime.)

### 3.8 Opcionales (Opcional.Id) — ids referenced in the manual's validations
| Id | Uso |
|---|---|
| 2 | Régimen de Promoción Industrial: project number, numeric 8 digits (1100/1104/1106; 0 if not covered) |
| 5 | RG 3668 exception code, alfanum 2: 01 Locador/Prestador, 02 Congresos/Eventos, 03 Op. RG 74, 04 Bienes de Cambio, 05 Ropa de trabajo, 06 Intermediario (1506/1507) |
| 61 | RG 3668 tipo de documento del firmante (per FEParamGetTiposDoc) (1508/1509) |
| 62 | RG 3668 número de documento del firmante, numeric ≤11 (1510) |
| 7 | RG 3668 carácter del firmante: 01 Titular, 02 Director/Presidente, 03 Apoderado, 04 Empleado (1511/1512) |
| 22 | FCE: Anulación — "S"/"N" (1464) |
| 23 | Referencia Comercial, alfanum ≤50, no repeats (1482/1483) |
| 27 | FCE: transferencia — "SCA" (Sistema de Circulación Abierta) or "ADC" (Agente de Depósito Colectivo) (1513/1514/1515) |
| 2101 | FCE: CBU emisor, numeric 22 (1462); must be registered, current, and belong to the emitter (1471) |
| 2102 | FCE: Alias, alfanum 6–20 (1463) |
| 2901 / 2902 | Seguros de Caución policy / endorsement. Send matching pairs of nonempty alphanumeric values up to 30 characters each for eligible SEGWS points of sale (10273–10282). |

Rules: only one RG's optional ids per invoice (813); non-FCE invoices must not
send 2101/2102/22/27 (1466); RG 3668 (ids 5,61,62,7) only for class-A docs
(CbteTipo 1,2,3,4,5,34,39,60,63) (1505).

---

## 4. Validation rules before granting CAE / Reglas de validación

Excluding (excluyente) → invoice rejected. Non-excluding (no excluyente) →
approved **with Observaciones**. Rounding: **Round Half Even**; tolerance for
every arithmetic check: relative error <= 0.01% OR absolute error <= 0.01
(multiplied by the number of alícuotas/tributos for the sum checks).

### 4.1 Amount arithmetic
- `ImpTotal = ImpTotConc + ImpNeto + ImpOpEx + ImpTrib + ImpIVA` (obs 724).
- `ImpIVA = Σ Iva[].Importe` (obs 725); `ImpTrib = Σ Tributos[].Importe` (1406).
- `Σ Iva[].BaseImp = ImpNeto` — not enforced for CbteTipo 2,3,7,8 (notas D/C)
  nor 52,53 (A con leyenda ND/NC) (1408/obs 10061).
- Each `AlicIva.Importe` must match `BaseImp × alícuota` (obs 1006; exempt for 2,3,7,8).
- All amounts >= 0; Double 13 integer + 2 decimal digits (717,718,719,723,1407,1409);
  MonCotiz 4+6; Tributo.Alic 3+2.
- ImpIVA=0 → Iva array may only contain Id=3 (0%); ImpIVA>0 → Iva required (715).
  ImpNeto>0 → AlicIva required (1427). ImpTrib=0 → no Tributos; >0 → required (1423).
- AlicIva.BaseImp must be >0 (may be 0/absent only for CbteTipo 2,3,7,8) (1009).

### 4.2 Numbering, dates, currency
- CbteDesde/CbteHasta: 1..99999999, CbteHasta >= CbteDesde (784/1416).
- Correlativity: number must be exactly last-authorized+1 for the PtoVta+CbteTipo
  (703; CAE code 10016 — consult FECompUltimoAutorizado) and CbteFch >= date of
  last authorized invoice (704).
- CbteFch format yyyymmdd (783); Concepto 1: within ±5 days (CAE; CAEA
  reg. informativo: up to +5 days after generation, not beyond the presentation
  month); Concepto 2/3: within ±10 days (CbteFch table / obs 1445 for
  contingencia vs CbteFchHsGen).
- FchServDesde/FchServHasta/FchVtoPago: only when Concepto 2/3 (727/728/729),
  format yyyymmdd (1413), FchServDesde <= FchServHasta (1412),
  FchVtoPago >= CbteFch (1411).
- MonId must exist (1401); MonCotiz: =1 for PES, >0 otherwise (726);
  CanMisMonExt ∈ {S,N} (820), omit for PES or send N (10241/822). MonCotiz must
  not exceed official quote +1 (821).
- PtoVta 1..99998 (1300), must be enabled for the emission type & not blocked (701).

### 4.3 Receiver / document rules (A, ALEY, B — incl. RG 4444 & RG 5616)
- Class A and ALEY require `CbteDesde == CbteHasta` (711) and `DocTipo = 80`
  (CUIT) (1403); DocNro must be a valid CUIT in 20000000000..60000000000 (1421);
  DocNro ≠ Auth.Cuit (788); receiver should be registered & ACTIVE in padrón
  (obs 708) and active in IVA or Monotributo (obs 1402).
- Class B/C: DocNro 0..99999999999 (1405); DocTipo must be a valid
  FEParamGetTiposDoc value when DocTipo/DocNro sent (1404); if DocTipo ∈
  {80,86,87} for single invoices, DocNro must be registered in padrón (obs 1420;
  waived for 80+23000000000 No Categorizado).
- RG 4444 threshold (monto en pesos según RG4444):
  - B invoices covering a range (CbteDesde≠CbteHasta): ImpTotal/(CbteHasta−CbteDesde+1)
    must be < threshold, DocTipo=99, DocNro=0 (1415/1422).
  - Single B/C >= threshold: DocTipo ≠ 99 and DocNro > 0 (1417).
  - Single B/C < threshold: DocTipo=99 → DocNro=0 (1418); DocTipo≠99 → DocNro>0 (1419).
- For types 6, 7 and 8 with DocTipo 80, DocNro 23000000000 and
  `ImpNeto + ImpIVA > 0`, include a positive amount for tax ID 13
  (10067/10283 for CAE and 1425/1527 for CAEA). This is distinct from a
  consumidor final without identification.
- ARCA checks that the document number matches the CUIT type (10284/1528).
- **RG 5616** requires `CondicionIVAReceptorId` on every detail. The SDK
  checks for a positive integer of at most two digits. Get the IDs for the
  voucher class through `FEParamGetCondicionIvaReceptor`. ARCA rejects
  unknown IDs (10242/823). A class mismatch causes rejection for CAE
  (10243) or an observation for CAEA (824).

### 4.4 Factura C / monotributistas (CbteTipo 11/12/13/15, 211/212/213)
- `CbteHasta == CbteDesde` (1433).
- `ImpTotConc = 0` (1434), `ImpOpEx = 0` (1435), `ImpIVA = 0` (1438);
  `ImpNeto` = subtotal (1436); `ImpTrib >= 0` (1437).
- `ImpTotal = ImpNeto + ImpTrib` (1439, with the standard error margin).
- The `<Iva>` array must NOT be sent (1443).
- Points of sale: type C requires PtoVta enabled as "Fact. Elect. (RECE) Exento
  en IVA" or "Monotributo" (+Contingencias variants); A/ALEY/B require RI-IVA
  RECE points (1444).
- Monotributo-specific observations on emission: 816 — invoice total exceeds
  the max Monotributo category cap → automatic exclusion, must register in the
  régimen general; 817 — total exceeds the emitter's current category (mind the
  next recategorización); 815 — at invoice date you were not enabled to issue
  A/ALEY, issue NC or annul. 814 — pending habilitación form for A/ALEY invoices.
  1429 — not enabled to issue "A" at that date (observed); 1431 — must be
  registered in the tax at emission date. 1516 — receiver of A/ALEY active in
  Monotributo: legend "El crédito fiscal discriminado ... sólo podrá ser
  computado a efectos del Procedimiento permanente de transición al Régimen
  General"; obs 1489 — receiver CUIT inactive for being in the apocryphal
  invoices list → credit not computable.

### 4.5 Associated invoices (CbtesAsoc)
- Only for CbteTipo 1,2,3,6,7,8,12,13,51,52,53,201,202,203,206,207,208,211,212,213 (807).
- CbteAsoc must be non-empty (800); PtoVta 1..99998 (802); Nro 1..99999999 (803);
  no duplicates (804). CAE rule 10060 also forbids associating a voucher
  with itself. Tipo > 0 (805). Cuit if sent = 11 numeric chars
  (mandatory for FCE ND/NC) (808).
- Expected asoc types by class (obs 806): informing 2/3 (ND/NC A) → asoc 1,2,3,4,5,34,39,60,63,88,991…;
  7/8 (B) → 6,7,8,9,10,35,40,61,64,88/991; 12/13 (C) → 11,12,13,15;
  52/53 (A con leyenda) → 51,52,53,54;
  informing 1,6,51 → remitos 91,88,988,990,991,993,994,995,996,997.
- Electronic asoc must exist in ARCA's bases (obs 801/809), be confirmed (810),
  share the same receiver (811); CbteFch of asoc required when asoc PtoVta is a
  Controlador Fiscal/FactuWeb (1502), not in the future (1503), yyyymmdd (1504);
  same month/year when asoc is electronic with later date (1501).
- ND/NC require CbtesAsoc or PeriodoAsoc (1491); facturas must not send
  PeriodoAsoc (1492); PeriodoAsoc needs FchDesde+FchHasta (1493/1494), valid
  yyyymmdd (1495/1496), > 01/01/2006 (1497), FchHasta >= FchDesde (1498),
  FchHasta <= CbteFch (1499); percepciones in Tributos → PeriodoAsoc within one
  month/year (1500).

### 4.6 FCE MiPyMEs (201..213) — highlights
- 1 invoice per request (10003); receiver DocTipo must be 80 CUIT (1487) and
  registered/active in padrón (1445/1446); receiver must have Domicilio Fiscal
  Electrónico (1458); emitter/receiver categorization + amount decide whether an
  FCE is mandatory (obs 1485, see micrositio).
- Facturas (201/206/211): FchVtoPago mandatory (1460, >= CbteFch/presentation
  date 1461); Opcionales mandatory (1459): CBU 2101 required (1465), 27
  (SCA/ADC) required (1515); must NOT send Anulación 22 (1468).
- ND/NC (202/203/207/208/212/213): CbtesAsoc mandatory (1450, with CbteFch 1455,
  asoc date <= own date 1456, must exist in ARCA 1457/1488); Anulación code 22
  ("S"/"N") mandatory (1470, semantics 1451); no CBU/Alias (1469); same currency
  as asoc or PES for FX-difference adjustments (1477); emitters/receivers must
  match (1478); asoc class must match A/B/C chain (1453/1454/1480/1481/1486);
  NC amount must not exceed the asoc balance (1479, obs 818: NC > asoc amount).
- FCE A requires an active IVA or Monotributo receiver (10177/1474).
  FCE B/C → active in IVA, Monotributo or Exento. No DocNro 23000000000 (1475).
  Receiver must be GRANDE or opted-in PYME (1476).

### 4.7 Actividades (regímenes cárnico/harinero/tabaco) — 16000s
16000/16001 Actividad required & non-empty if array sent; 16002 id must be an
enabled activity (FEParamGetActividades); 16003 no repeats; 16004 no mixing of
activity groups (cárnicas vs harineras vs tabaco); 16005 active for the emitter;
16006 cárnicas require Concepto 1 or 3; 16007-16012 required remito type per
group (995 cárnico; 993/994 harinero; 88 tabaco) and vice versa; 16013 RG
activities require CbtesAsoc; 16014 those remitos must not be associated to
another invoice already.

---

## 5. Common error / observation codes (quick index)

Auth & generic:
| Code | Meaning |
|---|---|
| 600 | ValidacionDeToken — token/sign invalid or Auth.Cuit not in the token's relation list |
| 601 | Auth.Cuit invalid/not authorized (representación) |
| 602 | No existen datos en nuestros registros — what FECompConsultar answers for a voucher ARCA does not hold |
| 10000 | Emitter CUIT must be registered and active in ARCA |
| 10001 | CantReg must be 1..9998 |
| 10002 | CantReg must equal number of detail records ("Informado: X, Enviado: Y") |
| 10003 | Detail count exceeds max per request (see FECompTotXRequest; FCE = 1) |
| 10016 | CbteDesde/CbteHasta: number (or date) does not match next-to-authorize — must be last authorized + 1 (FECompUltimoAutorizado) |
| 10018 | CbteFch out of allowed range (±5 days Concepto 1, ±10 days Concepto 2/3) |
| 10244 | ClaseCmp must be A, ALEY, B, C or 49 (FEParamGetCondicionIvaReceptor) |
| 10246 | Mandatory receiver IVA condition missing for CAE |

Shared detail-level codes (FECAEARegInformativo numbering; FECAESolicitar has
equivalent 10xxx codes with identical texts):
| Code | Meaning |
|---|---|
| 700 | CbteTipo invalid (list §3.1) |
| 701 | PtoVta not enabled for the emission type / blocked |
| 702 | (CAEA) CbteFch outside CAEA vigencia |
| 703 | Number must be last-informed + 1 (correlatividad) |
| 704 | CbteFch >= date of last invoice for same PtoVta+CbteTipo |
| 705 | (CAEA) CAEA must belong to the informing CUIT |
| 708 (obs) | Class-A DocNro must be registered & ACTIVE in padrón |
| 709 | PtoVta alta date <= CAEA vigencia-hasta |
| 711 | Class A & FCE: CbteDesde must equal CbteHasta |
| 713 | Concepto must be 1, 2 or 3 |
| 715 | ImpIVA=0 → only IVA id 3; ImpIVA>0 → Iva/AlicIva mandatory |
| 717/718/719/723 | ImpTotConc/ImpOpEx/ImpNeto/ImpTrib >= 0, 13+2 digits |
| 724 (obs) | ImpTotal = ImpTotConc+ImpNeto+ImpOpEx+ImpTrib+ImpIVA (margin 0.01%/0.01) |
| 725 (obs) | ImpIVA = Σ AlicIva.Importe |
| 726 | MonCotiz rules (PES=1; >0; optional only with CanMisMonExt=S) |
| 727/728/729 (obs) | FchServDesde/Hasta/FchVtoPago only for Concepto 2/3 |
| 780/782 | (CAEA) CAEA must be registered / 14-digit numeric |
| 781 | PtoVta alta date <= CbteFch |
| 783 | CbteFch mandatory yyyymmdd |
| 784 | CbteDesde/CbteHasta 1..99999999 |
| 788 | DocTipo 80: DocNro must differ from Auth.Cuit |
| 800–813 | CbtesAsoc structural rules (§4.5) |
| 814/815/816/817/818/819 (obs) | A/ALEY authorization pending or missing, Monotributo or category cap exceeded, credit note above associated amount, unknown receiver CUIT |
| 820/821/822 | CanMisMonExt S/N, MonCotiz vs official quote, PES permits only N or omission |
| 823/824 | Unknown receiver IVA condition or incompatible voucher class (§4.3) |
| 826 | Mandatory receiver IVA condition missing for CAEA |
| 900/905/906/907/908 | Tributo: Id required (FEParamGetTiposTributos); BaseImp req >=0; Alic req >=0; Importe >=0; Desc required if Id=99 |
| 1000/1003/1008/1009 | AlicIva: Id valid (optional for 2,3,7,8); Id must not repeat; Importe req >=0; BaseImp req >0 |
| 1006 (obs) | AlicIva.Importe inconsistent with alícuota percentage |
| 1100–1106 | Opcionales (Promoción Industrial id 2) rules |
| 1200–1209 | FECAEASinMovimientoInformar (§2.6) |
| 1300 | PtoVta 1..99998 |
| 1401–1443 | MonId/amount/date/C-invoice rules (see §4) |
| 1444 | PtoVta type must match invoice class (A/ALEY/B ↔ RI-IVA; C ↔ Exento/Monotributo) |
| 1445–1515 | FCE MiPyMEs rules (§4.6) + contingencia date range (obs 1445) |
| 1516 (obs) | Transitional-régimen legend for a Monotributo receiver on A/ALEY |
| 10100–10105 | FECAEASinMovimientoConsultar |
| 10200–10202, 10104 | FECompConsultar |
| 11000–11002 | FECompUltimoAutorizado |
| 12000–12002 | FEParamGetCotizacion |
| 15000–15018 | FECAEASolicitar / FECAEAConsultar |
| 16000–16014 | Actividades / remitos asociados |

---

## 6. Error-margin & rounding (Anexo)
- e_abs = |f_m − f_r|, e_rel = |f_m − f_r| / f_r (absolute values).
- Accepted when e_rel <= 0.01% or e_abs <= 0.01 (per-item checks); for the sum
  checks (725/1406/1408) the absolute tolerance scales with the number of
  alícuotas/tributos entered.
- Rounding criterion used by the service: **Round Half Even** (banker's rounding).

## 7. SDK implementation checklist
1. WSAA login (service `wsfe`), cache TA until expiry; send Auth on every call.
2. Bootstrap/refresh reference tables via FEParamGet* (don't hardcode; tables
   above are the manual's snapshot).
3. Before each emission: FECompUltimoAutorizado → number = last+1; keep date
   monotonicity per PtoVta+CbteTipo.
4. Enforce client-side: Concepto-dependent service dates, tipo-C amount rules,
   ImpTotal equation, IVA/tributo array coherence, MonId/MonCotiz, RG 5616
   CondicionIVAReceptorId (validated against invoice class), class-A DocTipo=80.
5. Treat `Resultado` per invoice; surface Observaciones even on approval;
   on `P` resume from first rejected invoice.
6. On transport timeout, reconcile with FECompConsultar before retrying.
