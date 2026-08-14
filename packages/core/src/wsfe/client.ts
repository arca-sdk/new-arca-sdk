import { resolveAuthTicket, type ArcaAuthInput } from "../auth";
import { normalizeCuit, type ArcaCuit } from "../cuit";
import { SoapTransport } from "../soap/transport";
import { decodeWsfeResult } from "./decode";
import { WSFE_NAMESPACE, WSFE_OPERATION_RESULT_TYPES } from "./metadata.generated";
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

  async FEDummy(): Promise<WsfeTypes.FEDummyResponse> {
    return (await this.call("FEDummy", {}, false)) as WsfeTypes.FEDummyResponse;
  }

  async FECAESolicitar(request: WsfeTypes.FECAESolicitarRequest): Promise<WsfeTypes.FECAESolicitarResponse> {
    return (await this.call("FECAESolicitar", request)) as WsfeTypes.FECAESolicitarResponse;
  }

  async FECompTotXRequest(): Promise<WsfeTypes.FECompTotXRequestResponse> {
    return (await this.call("FECompTotXRequest", {})) as WsfeTypes.FECompTotXRequestResponse;
  }

  async FECompUltimoAutorizado(
    request: WsfeTypes.FECompUltimoAutorizadoRequest,
  ): Promise<WsfeTypes.FECompUltimoAutorizadoResponse> {
    return (await this.call("FECompUltimoAutorizado", request)) as WsfeTypes.FECompUltimoAutorizadoResponse;
  }

  async FECompConsultar(request: WsfeTypes.FECompConsultarRequest): Promise<WsfeTypes.FECompConsultarResponse> {
    return (await this.call("FECompConsultar", request)) as WsfeTypes.FECompConsultarResponse;
  }

  async FECAEARegInformativo(
    request: WsfeTypes.FECAEARegInformativoRequest,
  ): Promise<WsfeTypes.FECAEARegInformativoResponse> {
    return (await this.call("FECAEARegInformativo", request)) as WsfeTypes.FECAEARegInformativoResponse;
  }

  async FECAEASolicitar(request: WsfeTypes.FECAEASolicitarRequest): Promise<WsfeTypes.FECAEASolicitarResponse> {
    return (await this.call("FECAEASolicitar", request)) as WsfeTypes.FECAEASolicitarResponse;
  }

  async FECAEASinMovimientoConsultar(
    request: WsfeTypes.FECAEASinMovimientoConsultarRequest,
  ): Promise<WsfeTypes.FECAEASinMovimientoConsultarResponse> {
    return (await this.call(
      "FECAEASinMovimientoConsultar",
      request,
    )) as WsfeTypes.FECAEASinMovimientoConsultarResponse;
  }

  async FECAEASinMovimientoInformar(
    request: WsfeTypes.FECAEASinMovimientoInformarRequest,
  ): Promise<WsfeTypes.FECAEASinMovimientoInformarResponse> {
    return (await this.call(
      "FECAEASinMovimientoInformar",
      request,
    )) as WsfeTypes.FECAEASinMovimientoInformarResponse;
  }

  async FECAEAConsultar(request: WsfeTypes.FECAEAConsultarRequest): Promise<WsfeTypes.FECAEAConsultarResponse> {
    return (await this.call("FECAEAConsultar", request)) as WsfeTypes.FECAEAConsultarResponse;
  }

  async FEParamGetCotizacion(
    request: WsfeTypes.FEParamGetCotizacionRequest = {},
  ): Promise<WsfeTypes.FEParamGetCotizacionResponse> {
    return (await this.call("FEParamGetCotizacion", request)) as WsfeTypes.FEParamGetCotizacionResponse;
  }

  async FEParamGetTiposTributos(): Promise<WsfeTypes.FEParamGetTiposTributosResponse> {
    return (await this.call("FEParamGetTiposTributos", {})) as WsfeTypes.FEParamGetTiposTributosResponse;
  }

  async FEParamGetTiposMonedas(): Promise<WsfeTypes.FEParamGetTiposMonedasResponse> {
    return (await this.call("FEParamGetTiposMonedas", {})) as WsfeTypes.FEParamGetTiposMonedasResponse;
  }

  async FEParamGetTiposIva(): Promise<WsfeTypes.FEParamGetTiposIvaResponse> {
    return (await this.call("FEParamGetTiposIva", {})) as WsfeTypes.FEParamGetTiposIvaResponse;
  }

  async FEParamGetTiposOpcional(): Promise<WsfeTypes.FEParamGetTiposOpcionalResponse> {
    return (await this.call("FEParamGetTiposOpcional", {})) as WsfeTypes.FEParamGetTiposOpcionalResponse;
  }

  async FEParamGetTiposConcepto(): Promise<WsfeTypes.FEParamGetTiposConceptoResponse> {
    return (await this.call("FEParamGetTiposConcepto", {})) as WsfeTypes.FEParamGetTiposConceptoResponse;
  }

  async FEParamGetPtosVenta(): Promise<WsfeTypes.FEParamGetPtosVentaResponse> {
    return (await this.call("FEParamGetPtosVenta", {})) as WsfeTypes.FEParamGetPtosVentaResponse;
  }

  async FEParamGetTiposCbte(): Promise<WsfeTypes.FEParamGetTiposCbteResponse> {
    return (await this.call("FEParamGetTiposCbte", {})) as WsfeTypes.FEParamGetTiposCbteResponse;
  }

  async FEParamGetCondicionIvaReceptor(
    request: WsfeTypes.FEParamGetCondicionIvaReceptorRequest = {},
  ): Promise<WsfeTypes.FEParamGetCondicionIvaReceptorResponse> {
    return (await this.call(
      "FEParamGetCondicionIvaReceptor",
      request,
    )) as WsfeTypes.FEParamGetCondicionIvaReceptorResponse;
  }

  async FEParamGetTiposDoc(): Promise<WsfeTypes.FEParamGetTiposDocResponse> {
    return (await this.call("FEParamGetTiposDoc", {})) as WsfeTypes.FEParamGetTiposDocResponse;
  }

  async FEParamGetTiposPaises(): Promise<WsfeTypes.FEParamGetTiposPaisesResponse> {
    return (await this.call("FEParamGetTiposPaises", {})) as WsfeTypes.FEParamGetTiposPaisesResponse;
  }

  async FEParamGetActividades(): Promise<WsfeTypes.FEParamGetActividadesResponse> {
    return (await this.call("FEParamGetActividades", {})) as WsfeTypes.FEParamGetActividadesResponse;
  }

  /** Alias for {@link FEDummy}. */
  async dummy(): Promise<WsfeTypes.FEDummyResponse> {
    return this.FEDummy();
  }

  /** Alias for {@link FECAESolicitar}. */
  async requestCAE(request: WsfeTypes.FECAESolicitarRequest): Promise<WsfeTypes.FECAESolicitarResponse> {
    return this.FECAESolicitar(request);
  }

  /** Alias for {@link FECompUltimoAutorizado}. */
  async getLastVoucher(
    request: WsfeTypes.FECompUltimoAutorizadoRequest,
  ): Promise<WsfeTypes.FECompUltimoAutorizadoResponse> {
    return this.FECompUltimoAutorizado(request);
  }

  /** Alias for {@link FECompConsultar}. */
  async consultVoucher(request: WsfeTypes.FECompConsultarRequest): Promise<WsfeTypes.FECompConsultarResponse> {
    return this.FECompConsultar(request);
  }

  private async call(
    operation: WsfeTypes.WsfeOperationName,
    request: object,
    withAuth = true,
  ): Promise<unknown> {
    const body = withAuth ? { Auth: await this.createAuthRequest(), ...request } : { ...request };
    const resultElement = await this.transport.invoke(operation, body, `${operation}Result`);
    const resultType = WSFE_OPERATION_RESULT_TYPES[operation] ?? "";

    return decodeWsfeResult(resultElement, resultType);
  }

  private async createAuthRequest(): Promise<WsfeTypes.FEAuthRequest> {
    const ticket = await resolveAuthTicket(this.auth);

    return {
      Token: ticket.token,
      Sign: ticket.sign,
      Cuit: this.cuit,
    };
  }
}
