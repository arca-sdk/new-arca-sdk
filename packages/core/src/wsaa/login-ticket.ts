import { ArcaAuthError } from "../errors";
import {
  decodeXmlEntities,
  directTextContent,
  findDescendantElement,
  parseXmlDocument,
  type Document,
} from "../xml";

export interface WsaaLoginTicket {
  token: string;
  sign: string;
  generationTime: Date;
  expirationTime: Date;
  rawXml: string;
}

/** Parses the WSAA loginTicketResponse XML (the decoded `loginCmsReturn` payload) using the DOM parser. */
export function parseLoginTicketResponse(xml: string): WsaaLoginTicket {
  const rawXml = ensurePlainXml(xml);
  let document: Document;

  try {
    document = parseXmlDocument(rawXml);
  } catch (cause) {
    throw new ArcaAuthError("WSAA loginTicketResponse is not valid XML.", { cause });
  }

  return {
    token: requiredText(document, "token"),
    sign: requiredText(document, "sign"),
    generationTime: requiredDate(document, "generationTime"),
    expirationTime: requiredDate(document, "expirationTime"),
    rawXml,
  };
}

function ensurePlainXml(value: string): string {
  if (value.includes("<loginTicketResponse")) {
    return value;
  }

  // Defensive: handle a double-escaped payload (entities inside the SOAP text node).
  const decoded = decodeXmlEntities(value);

  if (decoded.includes("<loginTicketResponse")) {
    return decoded;
  }

  throw new ArcaAuthError("WSAA loginCmsReturn did not contain a loginTicketResponse XML document.");
}

function requiredText(document: Document, localName: string): string {
  const element = findDescendantElement(document, localName);
  const text = element ? directTextContent(element).trim() : "";

  if (text.length === 0) {
    throw new ArcaAuthError(`WSAA loginTicketResponse is missing ${localName}.`);
  }

  return text;
}

function requiredDate(document: Document, localName: string): Date {
  const date = new Date(requiredText(document, localName));

  if (Number.isNaN(date.getTime())) {
    throw new ArcaAuthError(`WSAA loginTicketResponse field ${localName} is not a valid date.`);
  }

  return date;
}
