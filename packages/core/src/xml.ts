/**
 * Single XML utility module used by the SOAP transport and the WSAA parsers.
 * All XML parsing goes through @xmldom/xmldom; no regex-based XML handling.
 */
import { DOMParser } from "@xmldom/xmldom";
import type { Document, Element, Node } from "@xmldom/xmldom";

export type { Document, Element, Node };

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

const XML_ENTITY_PATTERN = /&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g;

/** Parses an XML string into a Document, throwing on any non-warning parser error. */
export function parseXmlDocument(xml: string): Document {
  const errors: string[] = [];
  const document = new DOMParser({
    onError: (level, message) => {
      if (level !== "warning") {
        errors.push(message);
      }
    },
  }).parseFromString(xml, "text/xml");

  if (errors.length > 0) {
    throw new Error(`Invalid XML: ${errors.join("; ")}`);
  }

  return document;
}

export function childElements(node: Node): Element[] {
  const elements: Element[] = [];

  for (let index = 0; index < node.childNodes.length; index += 1) {
    const child = node.childNodes.item(index);

    if (child?.nodeType === ELEMENT_NODE) {
      elements.push(child as Element);
    }
  }

  return elements;
}

export function findChildElement(node: Node, localName: string): Element | undefined {
  return childElements(node).find((child) => elementLocalName(child) === localName);
}

export function findDescendantElement(node: Node, localName: string): Element | undefined {
  for (const child of childElements(node)) {
    if (elementLocalName(child) === localName) {
      return child;
    }

    const descendant = findDescendantElement(child, localName);

    if (descendant) {
      return descendant;
    }
  }

  return undefined;
}

export function elementLocalName(element: Element): string {
  if (element.localName) {
    return element.localName;
  }

  const tagName = element.tagName;
  const separatorIndex = tagName.indexOf(":");
  return separatorIndex === -1 ? tagName : tagName.slice(separatorIndex + 1);
}

/** Concatenated text of the element's direct text/CDATA children (entity-decoded by the DOM parser). */
export function directTextContent(element: Element): string {
  let text = "";

  for (let index = 0; index < element.childNodes.length; index += 1) {
    const child = element.childNodes.item(index);

    if (child?.nodeType === TEXT_NODE || child?.nodeType === CDATA_SECTION_NODE) {
      text += child.nodeValue ?? "";
    }
  }

  return text;
}

export function isNilElement(element: Element): boolean {
  for (let index = 0; index < element.attributes.length; index += 1) {
    const attribute = element.attributes.item(index);

    if (!attribute) {
      continue;
    }

    if (attribute.name === "nil" || attribute.name.endsWith(":nil")) {
      const value = attribute.value.toLowerCase();

      if (value === "true" || value === "1") {
        return true;
      }
    }
  }

  return false;
}

export function escapeXmlText(value: unknown): string {
  const text = typeof value === "string" ? value : String(value);

  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Decodes the predefined XML entities plus numeric character references. */
export function decodeXmlEntities(value: string): string {
  return value.replaceAll(XML_ENTITY_PATTERN, (_entity, code: string) => {
    switch (code) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        if (code.startsWith("#x")) {
          return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
        }

        if (code.startsWith("#")) {
          return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
        }

        return `&${code};`;
    }
  });
}
