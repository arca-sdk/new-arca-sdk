import { childElements, directTextContent, elementLocalName, isNilElement, type Element } from "../xml";
import { WSFE_COMPLEX_TYPES, type WsfeFieldMetadata } from "./metadata.generated";

/**
 * Decodes a WSFEv1 response DOM element into a plain object using the static
 * metadata generated from the WSDL: repeated elements declared with
 * maxOccurs > 1 always become arrays, numeric fields are coerced with Number,
 * and everything else stays a string (dates keep ARCA's yyyymmdd format).
 */
export function decodeWsfeResult(element: Element, typeName: string): unknown {
  return decodeComplexElement(element, typeName);
}

function decodeComplexElement(element: Element, typeName: string | undefined): Record<string, unknown> {
  const metadata = typeName === undefined ? undefined : WSFE_COMPLEX_TYPES[typeName];
  const result: Record<string, unknown> = {};

  for (const child of childElements(element)) {
    const name = elementLocalName(child);
    const field = metadata?.[name];
    const value = decodeValue(child, field);

    if (value === undefined) {
      continue;
    }

    if (field?.array) {
      const existing = result[name];

      if (Array.isArray(existing)) {
        existing.push(value);
      } else {
        result[name] = [value];
      }

      continue;
    }

    if (Object.hasOwn(result, name)) {
      // Repeated element without array metadata: fold into an array anyway.
      const existing = result[name];
      result[name] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else {
      result[name] = value;
    }
  }

  return result;
}

function decodeValue(element: Element, field: WsfeFieldMetadata | undefined): unknown {
  if (isNilElement(element)) {
    return undefined;
  }

  if (field?.complexType !== undefined) {
    return decodeComplexElement(element, field.complexType);
  }

  if (childElements(element).length > 0) {
    // Unknown nested structure (schema drift): decode generically as strings.
    return decodeComplexElement(element, undefined);
  }

  const text = directTextContent(element).trim();

  switch (field?.primitive) {
    case "number":
      return text.length === 0 ? undefined : Number(text);
    case "boolean":
      return text === "true" || text === "1";
    default:
      return text;
  }
}
