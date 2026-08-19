import { ArcaNetworkError, ArcaSoapFaultError, ArcaUnexpectedResponseError, describeErrorChain } from "../errors";
import { getDefaultArcaFetch } from "../http/fetch";
import {
  childElements,
  directTextContent,
  elementLocalName,
  escapeXmlText,
  findChildElement,
  parseXmlDocument,
  type Element,
} from "../xml";

type FetchImplementation = typeof globalThis.fetch;

export interface SoapTransportOptions {
  endpoint: string;
  /** Target namespace of the request body element. */
  namespace: string;
  /** Builds the SOAPAction header value (without surrounding quotes) for an operation. */
  soapAction: (operation: string) => string;
  /**
   * "document" (default): the operation element carries the namespace as the
   * default xmlns, so children inherit it. "rpc": only the operation element
   * is qualified (via a prefix) and parameter children stay unqualified, as
   * rpc/literal services expect.
   */
  style?: "document" | "rpc";
  fetch?: FetchImplementation;
}

const SOAP11_ENVELOPE_NS = "http://schemas.xmlsoap.org/soap/envelope/";
const RESPONSE_SNIPPET_LENGTH = 400;

/**
 * Minimal SOAP 1.1 document/literal transport over native fetch.
 * One direct `invoke` per call: builds the envelope, POSTs it, detects SOAP
 * faults (1.1 and 1.2 shapes) and returns the `<Op>Result` DOM element.
 */
export class SoapTransport {
  lastRequestXml: string | undefined;
  lastResponseXml: string | undefined;

  private readonly fetchImpl: FetchImplementation;

  constructor(private readonly options: SoapTransportOptions) {
    // Default to the node:https-based fetch: ARCA's servers need an
    // ECDHE-only cipher list that native fetch cannot be configured with.
    const fetchImpl = options.fetch ?? getDefaultArcaFetch();

    if (typeof fetchImpl !== "function") {
      throw new ArcaUnexpectedResponseError("A fetch implementation is required to create a SOAP transport.");
    }

    this.fetchImpl = fetchImpl;
  }

  get endpoint(): string {
    return this.options.endpoint;
  }

  /**
   * Invokes a SOAP operation and returns the DOM element named `resultKey`
   * found inside the response body (e.g. `FECAESolicitarResult`).
   */
  async invoke(operation: string, body: unknown, resultKey: string): Promise<Element> {
    const endpoint = this.options.endpoint;
    const requestXml = this.buildEnvelope(operation, body);
    const soapAction = this.options.soapAction(operation);

    this.lastRequestXml = requestXml;
    this.lastResponseXml = undefined;

    let response: Response;
    let rawResponse: string;

    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Accept: "text/xml,application/xml,*/*",
          "Content-Type": "text/xml; charset=utf-8",
          SOAPAction: `"${soapAction}"`,
        },
        body: requestXml,
      });
      rawResponse = await response.text();
    } catch (cause) {
      throw new ArcaNetworkError(
        `SOAP operation ${operation} could not reach ${endpoint}: ${describeErrorChain(cause)}`,
        { cause, endpoint, operation },
      );
    }

    this.lastResponseXml = rawResponse;

    let document;

    try {
      document = parseXmlDocument(stripBom(rawResponse));
    } catch (cause) {
      throw new ArcaUnexpectedResponseError(
        `SOAP operation ${operation} returned a non-XML response (HTTP ${response.status}).`,
        {
          cause,
          endpoint,
          operation,
          responseSnippet: snippet(rawResponse),
          status: response.status,
        },
      );
    }

    const envelope = childElements(document).find((element) => elementLocalName(element) === "Envelope");
    const bodyElement = envelope ? findChildElement(envelope, "Body") : undefined;

    if (!bodyElement) {
      throw new ArcaUnexpectedResponseError(
        `SOAP operation ${operation} response did not contain an Envelope/Body (HTTP ${response.status}).`,
        {
          endpoint,
          operation,
          responseSnippet: snippet(rawResponse),
          status: response.status,
        },
      );
    }

    const faultElement = findChildElement(bodyElement, "Fault");

    if (faultElement) {
      throw createSoapFaultError(faultElement, { endpoint, operation });
    }

    if (!response.ok) {
      throw new ArcaUnexpectedResponseError(`SOAP operation ${operation} failed with HTTP ${response.status}.`, {
        endpoint,
        operation,
        responseSnippet: snippet(rawResponse),
        status: response.status,
      });
    }

    const responseElement = childElements(bodyElement)[0];
    const resultElement = responseElement
      ? elementLocalName(responseElement) === resultKey
        ? responseElement
        : findChildElement(responseElement, resultKey)
      : undefined;

    if (!resultElement) {
      throw new ArcaUnexpectedResponseError(`SOAP operation ${operation} did not return ${resultKey}.`, {
        endpoint,
        operation,
        responseSnippet: snippet(rawResponse),
        status: response.status,
      });
    }

    return resultElement;
  }

  private buildEnvelope(operation: string, body: unknown): string {
    const namespace = escapeXmlText(this.options.namespace);
    const message =
      this.options.style === "rpc"
        ? serializeElement(`ns1:${operation}`, body ?? {}, ` xmlns:ns1="${namespace}"`)
        : serializeElement(operation, body ?? {}, ` xmlns="${namespace}"`);

    return (
      '<?xml version="1.0" encoding="utf-8"?>' +
      `<soap:Envelope xmlns:soap="${SOAP11_ENVELOPE_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">` +
      "<soap:Body>" +
      message +
      "</soap:Body>" +
      "</soap:Envelope>"
    );
  }
}

function serializeElement(name: string, value: unknown, extraAttributes = ""): string {
  if (value === undefined) {
    return "";
  }

  if (Array.isArray(value)) {
    return value.map((item) => serializeElement(name, item, extraAttributes)).join("");
  }

  if (value === null) {
    return `<${name}${extraAttributes} xsi:nil="true"></${name}>`;
  }

  if (value instanceof Date) {
    return `<${name}${extraAttributes}>${value.toISOString()}</${name}>`;
  }

  if (typeof value === "object") {
    let content = "";

    for (const [childName, childValue] of Object.entries(value)) {
      content += serializeElement(childName, childValue);
    }

    return `<${name}${extraAttributes}>${content}</${name}>`;
  }

  return `<${name}${extraAttributes}>${escapeXmlText(value)}</${name}>`;
}

function createSoapFaultError(
  faultElement: Element,
  context: { endpoint: string; operation: string },
): ArcaSoapFaultError {
  // SOAP 1.1 shape: <faultcode>/<faultstring>. SOAP 1.2 shape: <Code><Value>/<Reason><Text>.
  const faultCode =
    textOfChild(faultElement, "faultcode") ?? textOfNestedChild(faultElement, ["Code", "Value"]);
  const faultString =
    textOfChild(faultElement, "faultstring") ?? textOfNestedChild(faultElement, ["Reason", "Text"]);
  const message =
    [faultCode, faultString].filter((part): part is string => typeof part === "string" && part.length > 0).join(": ") ||
    "SOAP fault";

  const options: ConstructorParameters<typeof ArcaSoapFaultError>[1] = {
    endpoint: context.endpoint,
    operation: context.operation,
  };

  if (faultCode !== undefined) {
    options.faultCode = faultCode;
  }

  if (faultString !== undefined) {
    options.faultString = faultString;
  }

  return new ArcaSoapFaultError(`SOAP operation ${context.operation} failed: ${message}`, options);
}

function textOfChild(parent: Element, localName: string): string | undefined {
  const child = findChildElement(parent, localName);
  return child ? directTextContent(child).trim() : undefined;
}

function textOfNestedChild(parent: Element, path: string[]): string | undefined {
  let current: Element | undefined = parent;

  for (const localName of path) {
    current = current ? findChildElement(current, localName) : undefined;
  }

  return current ? directTextContent(current).trim() : undefined;
}

function stripBom(value: string): string {
  return value.replace(/^\uFEFF/, "");
}

function snippet(value: string): string {
  return value.slice(0, RESPONSE_SNIPPET_LENGTH);
}
