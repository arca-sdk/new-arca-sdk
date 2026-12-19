import * as Effect from "effect/Effect";
import type { ArcaAuthError, ArcaConfigurationError } from "../errors";
import { resolveAuthTicketEffect, type ArcaAuthInput } from "../auth";
import { normalizeCuit, type ArcaCuit } from "../cuit";
import { SoapTransport, type SoapError } from "../soap/transport";
import { decodeWsfeResult } from "./decode";
import { WSFE_NAMESPACE, WSFE_OPERATION_RESULT_TYPES } from "./metadata.generated";
import { orderWsfeFields, voucherRequestError } from "./request";
import type * as WsfeTypes from "./types.generated";

export interface WsfeClientOptions {
  cuit: ArcaCuit;
  auth: ArcaAuthInput;
  endpoint: string;
  fetch?: typeof globalThis.fetch;
}

/**
 * Typed client for the WSFEv1 service. One method per operation, using the
 * official ARCA operation names. `Auth` is injected automatically from the
 * configured auth input; `FEDummy` performs no auth. Business-level errors
 * (`Errors.Err`, `Observaciones`) are returned in the typed responses, never
 * thrown.
 */
export class WsfeClient {
  private readonly cuit: number;
  private readonly auth: ArcaAuthInput;
  private readonly transport: SoapTransport;

  constructor(options: WsfeClientOptions) {
    this.cuit = normalizeCuit(options.cuit);
    this.auth = options.auth;
    this.transport = new SoapTransport({
      endpoint: options.endpoint,
      namespace: WSFE_NAMESPACE,
      soapAction: (operation) => `${WSFE_NAMESPACE}${operation}`,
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

  FEDummy(): Promise<WsfeTypes.FEDummyResponse> {
    return Effect.runPromise(this.execute("FEDummy"));
  }

  FECAESolicitar(request: WsfeTypes.FECAESolicitarRequest): Promise<WsfeTypes.FECAESolicitarResponse> {
    return Effect.runPromise(this.execute("FECAESolicitar", request));
  }

  FECompTotXRequest(): Promise<WsfeTypes.FECompTotXRequestResponse> {
    return Effect.runPromise(this.execute("FECompTotXRequest"));
  }

  FECompUltimoAutorizado(
    request: WsfeTypes.FECompUltimoAutorizadoRequest,
  ): Promise<WsfeTypes.FECompUltimoAutorizadoResponse> {
    return Effect.runPromise(this.execute("FECompUltimoAutorizado", request));
  }

  FECompConsultar(request: WsfeTypes.FECompConsultarRequest): Promise<WsfeTypes.FECompConsultarResponse> {
    return Effect.runPromise(this.execute("FECompConsultar", request));
  }

  FECAEARegInformativo(
    request: WsfeTypes.FECAEARegInformativoRequest,
  ): Promise<WsfeTypes.FECAEARegInformativoResponse> {
    return Effect.runPromise(this.execute("FECAEARegInformativo", request));
  }

  FECAEASolicitar(request: WsfeTypes.FECAEASolicitarRequest): Promise<WsfeTypes.FECAEASolicitarResponse> {
    return Effect.runPromise(this.execute("FECAEASolicitar", request));
  }

  FECAEASinMovimientoConsultar(
    request: WsfeTypes.FECAEASinMovimientoConsultarRequest,
  ): Promise<WsfeTypes.FECAEASinMovimientoConsultarResponse> {
    return Effect.runPromise(this.execute("FECAEASinMovimientoConsultar", request));
  }

  FECAEASinMovimientoInformar(
    request: WsfeTypes.FECAEASinMovimientoInformarRequest,
  ): Promise<WsfeTypes.FECAEASinMovimientoInformarResponse> {
    return Effect.runPromise(this.execute("FECAEASinMovimientoInformar", request));
  }

  FECAEAConsultar(request: WsfeTypes.FECAEAConsultarRequest): Promise<WsfeTypes.FECAEAConsultarResponse> {
    return Effect.runPromise(this.execute("FECAEAConsultar", request));
  }

  FEParamGetCotizacion(
    request: WsfeTypes.FEParamGetCotizacionRequest = {},
  ): Promise<WsfeTypes.FEParamGetCotizacionResponse> {
    return Effect.runPromise(this.execute("FEParamGetCotizacion", request));
  }

  FEParamGetTiposTributos(): Promise<WsfeTypes.FEParamGetTiposTributosResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposTributos"));
  }

  FEParamGetTiposMonedas(): Promise<WsfeTypes.FEParamGetTiposMonedasResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposMonedas"));
  }

  FEParamGetTiposIva(): Promise<WsfeTypes.FEParamGetTiposIvaResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposIva"));
  }

  FEParamGetTiposOpcional(): Promise<WsfeTypes.FEParamGetTiposOpcionalResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposOpcional"));
  }

  FEParamGetTiposConcepto(): Promise<WsfeTypes.FEParamGetTiposConceptoResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposConcepto"));
  }

  FEParamGetPtosVenta(): Promise<WsfeTypes.FEParamGetPtosVentaResponse> {
    return Effect.runPromise(this.execute("FEParamGetPtosVenta"));
  }

  FEParamGetTiposCbte(): Promise<WsfeTypes.FEParamGetTiposCbteResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposCbte"));
  }

  FEParamGetCondicionIvaReceptor(
    request: WsfeTypes.FEParamGetCondicionIvaReceptorRequest = {},
  ): Promise<WsfeTypes.FEParamGetCondicionIvaReceptorResponse> {
    return Effect.runPromise(this.execute("FEParamGetCondicionIvaReceptor", request));
  }

  FEParamGetTiposDoc(): Promise<WsfeTypes.FEParamGetTiposDocResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposDoc"));
  }

  FEParamGetTiposPaises(): Promise<WsfeTypes.FEParamGetTiposPaisesResponse> {
    return Effect.runPromise(this.execute("FEParamGetTiposPaises"));
  }

  FEParamGetActividades(): Promise<WsfeTypes.FEParamGetActividadesResponse> {
    return Effect.runPromise(this.execute("FEParamGetActividades"));
  }

  /** Alias for {@link FEDummy}. */
  dummy(): Promise<WsfeTypes.FEDummyResponse> {
    return this.FEDummy();
  }

  /** Alias for {@link FECAESolicitar}. */
  requestCAE(request: WsfeTypes.FECAESolicitarRequest): Promise<WsfeTypes.FECAESolicitarResponse> {
    return this.FECAESolicitar(request);
  }

  /** Alias for {@link FECompUltimoAutorizado}. */
  getLastVoucher(
    request: WsfeTypes.FECompUltimoAutorizadoRequest,
  ): Promise<WsfeTypes.FECompUltimoAutorizadoResponse> {
    return this.FECompUltimoAutorizado(request);
  }

  /** Alias for {@link FECompConsultar}. */
  consultVoucher(request: WsfeTypes.FECompConsultarRequest): Promise<WsfeTypes.FECompConsultarResponse> {
    return this.FECompConsultar(request);
  }

  /** Lazy, interruptible counterpart of each Promise method, with the same arguments and result. */
  execute<Op extends WsfeTypes.WsfeOperationName>(
    operation: Op,
    ...args: Parameters<WsfeClient[Op]>
  ): Effect.Effect<Awaited<ReturnType<WsfeClient[Op]>>, ArcaAuthError | ArcaConfigurationError | SoapError> {
    const { cuit, auth, transport } = this;
    return Effect.gen(function* () {
      // Snapshot the fields we validate before yielding to a ticket provider.
      // Reserve Auth's place in the sequence and only fill it from our ticket.
      const body = orderWsfeFields(
        operation === "FEDummy" ? {} : { ...args[0], Auth: undefined },
        operation,
      ) as Record<string, unknown>;
      const error = voucherRequestError(operation, body);
      if (error) return yield* Effect.fail(error);
      if (operation !== "FEDummy") {
        const ticket = yield* resolveAuthTicketEffect(auth);
        body.Auth = { Token: ticket.token, Sign: ticket.sign, Cuit: cuit };
      }
      const result = yield* transport.invoke(operation, body, `${operation}Result`);
      const resultType = WSFE_OPERATION_RESULT_TYPES[operation] ?? "";
      return decodeWsfeResult(result, resultType) as Awaited<ReturnType<WsfeClient[Op]>>;
    });
  }
}
