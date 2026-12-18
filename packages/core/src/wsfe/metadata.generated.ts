/*
 * GENERATED FILE - do not edit by hand.
 * Produced by scripts/generate-wsfe-metadata.mjs from wsdl/wsfev1.homo.wsdl.
 *
 * Field maps preserve xs:sequence order for WSFEv1 requests, including
 * inline operation types. The response decoder uses the same maps for
 * repeated fields, nested types and numeric/boolean coercion.
 */

export type WsfePrimitiveKind = "string" | "number" | "boolean";

export interface WsfeFieldMetadata {
  array?: true;
  /** Name of the nested complex type (key into WSFE_COMPLEX_TYPES). */
  complexType?: string;
  /** Coercion for leaf values; absent when complexType is set. */
  primitive?: WsfePrimitiveKind;
}

export type WsfeComplexTypeMetadata = Readonly<Record<string, WsfeFieldMetadata>>;

export const WSFE_NAMESPACE = "http://ar.gov.afip.dif.FEV1/";

/** Complex types with extension bases flattened into their field maps. */
export const WSFE_COMPLEX_TYPES: Readonly<Record<string, WsfeComplexTypeMetadata>> = {
  "Actividad": {
    "Id": { primitive: "number" },
  },
  "ActividadesTipo": {
    "Id": { primitive: "number" },
    "Orden": { primitive: "number" },
    "Desc": { primitive: "string" },
  },
  "AlicIva": {
    "Id": { primitive: "number" },
    "BaseImp": { primitive: "number" },
    "Importe": { primitive: "number" },
  },
  "ArrayOfActividad": {
    "Actividad": { array: true, complexType: "Actividad" },
  },
  "ArrayOfActividadesTipo": {
    "ActividadesTipo": { array: true, complexType: "ActividadesTipo" },
  },
  "ArrayOfAlicIva": {
    "AlicIva": { array: true, complexType: "AlicIva" },
  },
  "ArrayOfCbteAsoc": {
    "CbteAsoc": { array: true, complexType: "CbteAsoc" },
  },
  "ArrayOfCbteTipo": {
    "CbteTipo": { array: true, complexType: "CbteTipo" },
  },
  "ArrayOfComprador": {
    "Comprador": { array: true, complexType: "Comprador" },
  },
  "ArrayOfConceptoTipo": {
    "ConceptoTipo": { array: true, complexType: "ConceptoTipo" },
  },
  "ArrayOfCondicionIvaReceptor": {
    "CondicionIvaReceptor": { array: true, complexType: "CondicionIvaReceptor" },
  },
  "ArrayOfDocTipo": {
    "DocTipo": { array: true, complexType: "DocTipo" },
  },
  "ArrayOfErr": {
    "Err": { array: true, complexType: "Err" },
  },
  "ArrayOfEvt": {
    "Evt": { array: true, complexType: "Evt" },
  },
  "ArrayOfFECAEADetRequest": {
    "FECAEADetRequest": { array: true, complexType: "FECAEADetRequest" },
  },
  "ArrayOfFECAEADetResponse": {
    "FECAEADetResponse": { array: true, complexType: "FECAEADetResponse" },
  },
  "ArrayOfFECAEASinMov": {
    "FECAEASinMov": { array: true, complexType: "FECAEASinMov" },
  },
  "ArrayOfFECAEDetRequest": {
    "FECAEDetRequest": { array: true, complexType: "FECAEDetRequest" },
  },
  "ArrayOfFECAEDetResponse": {
    "FECAEDetResponse": { array: true, complexType: "FECAEDetResponse" },
  },
  "ArrayOfIvaTipo": {
    "IvaTipo": { array: true, complexType: "IvaTipo" },
  },
  "ArrayOfMoneda": {
    "Moneda": { array: true, complexType: "Moneda" },
  },
  "ArrayOfObs": {
    "Obs": { array: true, complexType: "Obs" },
  },
  "ArrayOfOpcional": {
    "Opcional": { array: true, complexType: "Opcional" },
  },
  "ArrayOfOpcionalTipo": {
    "OpcionalTipo": { array: true, complexType: "OpcionalTipo" },
  },
  "ArrayOfPaisTipo": {
    "PaisTipo": { array: true, complexType: "PaisTipo" },
  },
  "ArrayOfPtoVenta": {
    "PtoVenta": { array: true, complexType: "PtoVenta" },
  },
  "ArrayOfTributo": {
    "Tributo": { array: true, complexType: "Tributo" },
  },
  "ArrayOfTributoTipo": {
    "TributoTipo": { array: true, complexType: "TributoTipo" },
  },
  "CbteAsoc": {
    "Tipo": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "Nro": { primitive: "number" },
    "Cuit": { primitive: "string" },
    "CbteFch": { primitive: "string" },
  },
  "CbteTipo": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "CbteTipoResponse": {
    "ResultGet": { complexType: "ArrayOfCbteTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "Comprador": {
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "Porcentaje": { primitive: "number" },
  },
  "ConceptoTipo": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "ConceptoTipoResponse": {
    "ResultGet": { complexType: "ArrayOfConceptoTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "CondicionIvaReceptor": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
    "Cmp_Clase": { primitive: "string" },
  },
  "CondicionIvaReceptorResponse": {
    "ResultGet": { complexType: "ArrayOfCondicionIvaReceptor" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "Cotizacion": {
    "MonId": { primitive: "string" },
    "MonCotiz": { primitive: "number" },
    "FchCotiz": { primitive: "string" },
  },
  "DocTipo": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "DocTipoResponse": {
    "ResultGet": { complexType: "ArrayOfDocTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "DummyResponse": {
    "AppServer": { primitive: "string" },
    "DbServer": { primitive: "string" },
    "AuthServer": { primitive: "string" },
  },
  "Err": {
    "Code": { primitive: "number" },
    "Msg": { primitive: "string" },
  },
  "Evt": {
    "Code": { primitive: "number" },
    "Msg": { primitive: "string" },
  },
  "FEActividadesResponse": {
    "ResultGet": { complexType: "ArrayOfActividadesTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FEAuthRequest": {
    "Token": { primitive: "string" },
    "Sign": { primitive: "string" },
    "Cuit": { primitive: "number" },
  },
  "FECAEACabRequest": {
    "CantReg": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
  },
  "FECAEACabResponse": {
    "Cuit": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
    "FchProceso": { primitive: "string" },
    "CantReg": { primitive: "number" },
    "Resultado": { primitive: "string" },
    "Reproceso": { primitive: "string" },
  },
  "FECAEAConsultar": {
    "Auth": { complexType: "FEAuthRequest" },
    "Periodo": { primitive: "number" },
    "Orden": { primitive: "number" },
  },
  "FECAEADetRequest": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "ImpTotal": { primitive: "number" },
    "ImpTotConc": { primitive: "number" },
    "ImpNeto": { primitive: "number" },
    "ImpOpEx": { primitive: "number" },
    "ImpTrib": { primitive: "number" },
    "ImpIVA": { primitive: "number" },
    "FchServDesde": { primitive: "string" },
    "FchServHasta": { primitive: "string" },
    "FchVtoPago": { primitive: "string" },
    "MonId": { primitive: "string" },
    "MonCotiz": { primitive: "number" },
    "CanMisMonExt": { primitive: "string" },
    "CondicionIVAReceptorId": { primitive: "number" },
    "CbtesAsoc": { complexType: "ArrayOfCbteAsoc" },
    "Tributos": { complexType: "ArrayOfTributo" },
    "Iva": { complexType: "ArrayOfAlicIva" },
    "Opcionales": { complexType: "ArrayOfOpcional" },
    "Compradores": { complexType: "ArrayOfComprador" },
    "PeriodoAsoc": { complexType: "Periodo" },
    "Actividades": { complexType: "ArrayOfActividad" },
    "CAEA": { primitive: "string" },
    "CbteFchHsGen": { primitive: "string" },
  },
  "FECAEADetResponse": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "Resultado": { primitive: "string" },
    "Observaciones": { complexType: "ArrayOfObs" },
    "CAEA": { primitive: "string" },
  },
  "FECAEAGet": {
    "CAEA": { primitive: "string" },
    "Periodo": { primitive: "number" },
    "Orden": { primitive: "number" },
    "FchVigDesde": { primitive: "string" },
    "FchVigHasta": { primitive: "string" },
    "FchTopeInf": { primitive: "string" },
    "FchProceso": { primitive: "string" },
    "Observaciones": { complexType: "ArrayOfObs" },
  },
  "FECAEAGetResponse": {
    "ResultGet": { complexType: "FECAEAGet" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FECAEARegInformativo": {
    "Auth": { complexType: "FEAuthRequest" },
    "FeCAEARegInfReq": { complexType: "FECAEARequest" },
  },
  "FECAEARequest": {
    "FeCabReq": { complexType: "FECAEACabRequest" },
    "FeDetReq": { complexType: "ArrayOfFECAEADetRequest" },
  },
  "FECAEAResponse": {
    "FeCabResp": { complexType: "FECAEACabResponse" },
    "FeDetResp": { complexType: "ArrayOfFECAEADetResponse" },
    "Events": { complexType: "ArrayOfEvt" },
    "Errors": { complexType: "ArrayOfErr" },
  },
  "FECAEASinMov": {
    "CAEA": { primitive: "string" },
    "FchProceso": { primitive: "string" },
    "PtoVta": { primitive: "number" },
  },
  "FECAEASinMovConsResponse": {
    "ResultGet": { complexType: "ArrayOfFECAEASinMov" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FECAEASinMovResponse": {
    "CAEA": { primitive: "string" },
    "FchProceso": { primitive: "string" },
    "PtoVta": { primitive: "number" },
    "Resultado": { primitive: "string" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FECAEASinMovimientoConsultar": {
    "Auth": { complexType: "FEAuthRequest" },
    "CAEA": { primitive: "string" },
    "PtoVta": { primitive: "number" },
  },
  "FECAEASinMovimientoInformar": {
    "Auth": { complexType: "FEAuthRequest" },
    "PtoVta": { primitive: "number" },
    "CAEA": { primitive: "string" },
  },
  "FECAEASolicitar": {
    "Auth": { complexType: "FEAuthRequest" },
    "Periodo": { primitive: "number" },
    "Orden": { primitive: "number" },
  },
  "FECAECabRequest": {
    "CantReg": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
  },
  "FECAECabResponse": {
    "Cuit": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
    "FchProceso": { primitive: "string" },
    "CantReg": { primitive: "number" },
    "Resultado": { primitive: "string" },
    "Reproceso": { primitive: "string" },
  },
  "FECAEDetRequest": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "ImpTotal": { primitive: "number" },
    "ImpTotConc": { primitive: "number" },
    "ImpNeto": { primitive: "number" },
    "ImpOpEx": { primitive: "number" },
    "ImpTrib": { primitive: "number" },
    "ImpIVA": { primitive: "number" },
    "FchServDesde": { primitive: "string" },
    "FchServHasta": { primitive: "string" },
    "FchVtoPago": { primitive: "string" },
    "MonId": { primitive: "string" },
    "MonCotiz": { primitive: "number" },
    "CanMisMonExt": { primitive: "string" },
    "CondicionIVAReceptorId": { primitive: "number" },
    "CbtesAsoc": { complexType: "ArrayOfCbteAsoc" },
    "Tributos": { complexType: "ArrayOfTributo" },
    "Iva": { complexType: "ArrayOfAlicIva" },
    "Opcionales": { complexType: "ArrayOfOpcional" },
    "Compradores": { complexType: "ArrayOfComprador" },
    "PeriodoAsoc": { complexType: "Periodo" },
    "Actividades": { complexType: "ArrayOfActividad" },
  },
  "FECAEDetResponse": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "Resultado": { primitive: "string" },
    "Observaciones": { complexType: "ArrayOfObs" },
    "CAE": { primitive: "string" },
    "CAEFchVto": { primitive: "string" },
  },
  "FECAERequest": {
    "FeCabReq": { complexType: "FECAECabRequest" },
    "FeDetReq": { complexType: "ArrayOfFECAEDetRequest" },
  },
  "FECAEResponse": {
    "FeCabResp": { complexType: "FECAECabResponse" },
    "FeDetResp": { complexType: "ArrayOfFECAEDetResponse" },
    "Events": { complexType: "ArrayOfEvt" },
    "Errors": { complexType: "ArrayOfErr" },
  },
  "FECAESolicitar": {
    "Auth": { complexType: "FEAuthRequest" },
    "FeCAEReq": { complexType: "FECAERequest" },
  },
  "FECabRequest": {
    "CantReg": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
  },
  "FECabResponse": {
    "Cuit": { primitive: "number" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
    "FchProceso": { primitive: "string" },
    "CantReg": { primitive: "number" },
    "Resultado": { primitive: "string" },
    "Reproceso": { primitive: "string" },
  },
  "FECompConsResponse": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "ImpTotal": { primitive: "number" },
    "ImpTotConc": { primitive: "number" },
    "ImpNeto": { primitive: "number" },
    "ImpOpEx": { primitive: "number" },
    "ImpTrib": { primitive: "number" },
    "ImpIVA": { primitive: "number" },
    "FchServDesde": { primitive: "string" },
    "FchServHasta": { primitive: "string" },
    "FchVtoPago": { primitive: "string" },
    "MonId": { primitive: "string" },
    "MonCotiz": { primitive: "number" },
    "CanMisMonExt": { primitive: "string" },
    "CondicionIVAReceptorId": { primitive: "number" },
    "CbtesAsoc": { complexType: "ArrayOfCbteAsoc" },
    "Tributos": { complexType: "ArrayOfTributo" },
    "Iva": { complexType: "ArrayOfAlicIva" },
    "Opcionales": { complexType: "ArrayOfOpcional" },
    "Compradores": { complexType: "ArrayOfComprador" },
    "PeriodoAsoc": { complexType: "Periodo" },
    "Actividades": { complexType: "ArrayOfActividad" },
    "Resultado": { primitive: "string" },
    "CodAutorizacion": { primitive: "string" },
    "EmisionTipo": { primitive: "string" },
    "FchVto": { primitive: "string" },
    "FchProceso": { primitive: "string" },
    "Observaciones": { complexType: "ArrayOfObs" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
  },
  "FECompConsultaReq": {
    "CbteTipo": { primitive: "number" },
    "CbteNro": { primitive: "number" },
    "PtoVta": { primitive: "number" },
  },
  "FECompConsultaResponse": {
    "ResultGet": { complexType: "FECompConsResponse" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FECompConsultar": {
    "Auth": { complexType: "FEAuthRequest" },
    "FeCompConsReq": { complexType: "FECompConsultaReq" },
  },
  "FECompTotXRequest": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FECompUltimoAutorizado": {
    "Auth": { complexType: "FEAuthRequest" },
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
  },
  "FECotizacionResponse": {
    "ResultGet": { complexType: "Cotizacion" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FEDetRequest": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "ImpTotal": { primitive: "number" },
    "ImpTotConc": { primitive: "number" },
    "ImpNeto": { primitive: "number" },
    "ImpOpEx": { primitive: "number" },
    "ImpTrib": { primitive: "number" },
    "ImpIVA": { primitive: "number" },
    "FchServDesde": { primitive: "string" },
    "FchServHasta": { primitive: "string" },
    "FchVtoPago": { primitive: "string" },
    "MonId": { primitive: "string" },
    "MonCotiz": { primitive: "number" },
    "CanMisMonExt": { primitive: "string" },
    "CondicionIVAReceptorId": { primitive: "number" },
    "CbtesAsoc": { complexType: "ArrayOfCbteAsoc" },
    "Tributos": { complexType: "ArrayOfTributo" },
    "Iva": { complexType: "ArrayOfAlicIva" },
    "Opcionales": { complexType: "ArrayOfOpcional" },
    "Compradores": { complexType: "ArrayOfComprador" },
    "PeriodoAsoc": { complexType: "Periodo" },
    "Actividades": { complexType: "ArrayOfActividad" },
  },
  "FEDetResponse": {
    "Concepto": { primitive: "number" },
    "DocTipo": { primitive: "number" },
    "DocNro": { primitive: "number" },
    "CbteDesde": { primitive: "number" },
    "CbteHasta": { primitive: "number" },
    "CbteFch": { primitive: "string" },
    "Resultado": { primitive: "string" },
    "Observaciones": { complexType: "ArrayOfObs" },
  },
  "FEDummy": {},
  "FEPaisResponse": {
    "ResultGet": { complexType: "ArrayOfPaisTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FEParamGetActividades": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetCondicionIvaReceptor": {
    "Auth": { complexType: "FEAuthRequest" },
    "ClaseCmp": { primitive: "string" },
  },
  "FEParamGetCotizacion": {
    "Auth": { complexType: "FEAuthRequest" },
    "MonId": { primitive: "string" },
    "FchCotiz": { primitive: "string" },
  },
  "FEParamGetPtosVenta": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposCbte": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposConcepto": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposDoc": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposIva": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposMonedas": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposOpcional": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposPaises": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEParamGetTiposTributos": {
    "Auth": { complexType: "FEAuthRequest" },
  },
  "FEPtoVentaResponse": {
    "ResultGet": { complexType: "ArrayOfPtoVenta" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FERecuperaLastCbteResponse": {
    "PtoVta": { primitive: "number" },
    "CbteTipo": { primitive: "number" },
    "CbteNro": { primitive: "number" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FERegXReqResponse": {
    "RegXReq": { primitive: "number" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "FETributoResponse": {
    "ResultGet": { complexType: "ArrayOfTributoTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "IvaTipo": {
    "Id": { primitive: "string" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "IvaTipoResponse": {
    "ResultGet": { complexType: "ArrayOfIvaTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "Moneda": {
    "Id": { primitive: "string" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "MonedaResponse": {
    "ResultGet": { complexType: "ArrayOfMoneda" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "Obs": {
    "Code": { primitive: "number" },
    "Msg": { primitive: "string" },
  },
  "Opcional": {
    "Id": { primitive: "string" },
    "Valor": { primitive: "string" },
  },
  "OpcionalTipo": {
    "Id": { primitive: "string" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "OpcionalTipoResponse": {
    "ResultGet": { complexType: "ArrayOfOpcionalTipo" },
    "Errors": { complexType: "ArrayOfErr" },
    "Events": { complexType: "ArrayOfEvt" },
  },
  "PaisTipo": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
  },
  "Periodo": {
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
  "PtoVenta": {
    "Nro": { primitive: "number" },
    "EmisionTipo": { primitive: "string" },
    "Bloqueado": { primitive: "string" },
    "FchBaja": { primitive: "string" },
  },
  "Tributo": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
    "BaseImp": { primitive: "number" },
    "Alic": { primitive: "number" },
    "Importe": { primitive: "number" },
  },
  "TributoTipo": {
    "Id": { primitive: "number" },
    "Desc": { primitive: "string" },
    "FchDesde": { primitive: "string" },
    "FchHasta": { primitive: "string" },
  },
};

/** Operation name -> complex type of its <Op>Result element. */
export const WSFE_OPERATION_RESULT_TYPES: Readonly<Record<string, string>> = {
  "FECAEAConsultar": "FECAEAGetResponse",
  "FECAEARegInformativo": "FECAEAResponse",
  "FECAEASinMovimientoConsultar": "FECAEASinMovConsResponse",
  "FECAEASinMovimientoInformar": "FECAEASinMovResponse",
  "FECAEASolicitar": "FECAEAGetResponse",
  "FECAESolicitar": "FECAEResponse",
  "FECompConsultar": "FECompConsultaResponse",
  "FECompTotXRequest": "FERegXReqResponse",
  "FECompUltimoAutorizado": "FERecuperaLastCbteResponse",
  "FEDummy": "DummyResponse",
  "FEParamGetActividades": "FEActividadesResponse",
  "FEParamGetCondicionIvaReceptor": "CondicionIvaReceptorResponse",
  "FEParamGetCotizacion": "FECotizacionResponse",
  "FEParamGetPtosVenta": "FEPtoVentaResponse",
  "FEParamGetTiposCbte": "CbteTipoResponse",
  "FEParamGetTiposConcepto": "ConceptoTipoResponse",
  "FEParamGetTiposDoc": "DocTipoResponse",
  "FEParamGetTiposIva": "IvaTipoResponse",
  "FEParamGetTiposMonedas": "MonedaResponse",
  "FEParamGetTiposOpcional": "OpcionalTipoResponse",
  "FEParamGetTiposPaises": "FEPaisResponse",
  "FEParamGetTiposTributos": "FETributoResponse",
};
