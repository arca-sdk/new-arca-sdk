import { ArcaConfigurationError } from "../errors";
import { isIsoDate } from "../format";
import { WSFE_COMPLEX_TYPES } from "./metadata.generated";
import type { FECAEARegInformativoRequest, FECAESolicitarRequest, WsfeOperationName } from "./types.generated";

/** The SOAP serializer walks own keys in insertion order. Rebuild each WSFE
 * record in xs:sequence order, keeping repeated elements in caller order. */
export function orderWsfeFields(value: unknown, typeName: string): unknown {
  if (Array.isArray(value)) return value.map((item) => orderWsfeFields(item, typeName));
  const fields = WSFE_COMPLEX_TYPES[typeName];
  if (!fields || !value || typeof value !== "object") return value;

  const input = value as Record<string, unknown>;
  const ordered: Record<string, unknown> = Object.create(null);
  for (const [name, field] of Object.entries(fields)) {
    if (!Object.hasOwn(input, name)) continue;
    ordered[name] = field.complexType ? orderWsfeFields(input[name], field.complexType) : input[name];
  }
  // Preserve unknown extension fields after the known sequence.
  for (const name of Object.keys(input)) {
    if (!Object.hasOwn(fields, name)) ordered[name] = input[name];
  }
  return ordered;
}

/** ARCA maintains the list of valid IDs per class in FEParamGetCondicionIvaReceptor. */
export function validReceiverIva(id: number): boolean {
  return Number.isInteger(id) && id > 0 && id <= 99;
}

function validGenerationTime(value: unknown): boolean {
  return typeof value === "string" &&
    /^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(value) &&
    isIsoDate(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`);
}

/** Required by the business rules even though the WSDL allows omission. */
export function voucherRequestError(operation: WsfeOperationName, request: unknown): ArcaConfigurationError | undefined {
  if (operation !== "FECAESolicitar" && operation !== "FECAEARegInformativo") return;
  const details = operation === "FECAESolicitar"
    ? (request as FECAESolicitarRequest)?.FeCAEReq?.FeDetReq?.FECAEDetRequest
    : (request as FECAEARegInformativoRequest)?.FeCAEARegInfReq?.FeDetReq?.FECAEADetRequest;
  if (!Array.isArray(details) || details.length === 0) {
    return new ArcaConfigurationError(`${operation} requires at least one voucher detail.`, { operation });
  }
  for (const [index, detail] of details.entries()) {
    if (!validReceiverIva(detail?.CondicionIVAReceptorId)) {
      return new ArcaConfigurationError(
        `${operation} detail ${index + 1} requires a valid CondicionIVAReceptorId.`, { operation },
      );
    }
    if (
      operation === "FECAEARegInformativo" &&
      (!("CbteFchHsGen" in detail) || !validGenerationTime(detail.CbteFchHsGen))
    ) {
      return new ArcaConfigurationError(
        `${operation} detail ${index + 1} requires CbteFchHsGen in YYYYMMDDhhmmss format.`, { operation },
      );
    }
  }
}
