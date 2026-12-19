#!/usr/bin/env node
/**
 * One-off generator: parses wsdl/wsfev1.homo.wsdl and emits
 * src/wsfe/metadata.generated.ts with the field order for requests and
 * the metadata needed to decode each operation's result.
 *
 * Run from packages/core: node scripts/generate-wsfe-metadata.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser } from "@xmldom/xmldom";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wsdlPath = resolve(packageRoot, "wsdl/wsfev1.homo.wsdl");
const outputPath = resolve(packageRoot, "src/wsfe/metadata.generated.ts");

const XSD_NS = "http://www.w3.org/2001/XMLSchema";
const NUMBER_TYPES = new Set([
  "byte", "decimal", "double", "float", "int", "integer", "long",
  "negativeInteger", "nonNegativeInteger", "nonPositiveInteger", "positiveInteger",
  "short", "unsignedByte", "unsignedInt", "unsignedLong", "unsignedShort",
]);
const BOOLEAN_TYPES = new Set(["boolean"]);

const xml = await readFile(wsdlPath, "utf8");
const document = new DOMParser({
  onError: (level, message) => {
    if (level !== "warning") {
      throw new Error(`WSDL parse error: ${message}`);
    }
  },
}).parseFromString(xml, "text/xml");

const schema = firstDescendant(document.documentElement, XSD_NS, "schema");
if (!schema) throw new Error("WSDL has no schema element.");

/** @type {Map<string, {base?: string, fields: Array<{name: string, meta: object}>}>} */
const complexTypes = new Map();
/** @type {Map<string, string>} operation name -> result complex type name */
const operations = new Map();
/** @type {Set<string>} names of top-level request elements */
const requestElements = new Set();

for (const child of elementChildren(schema)) {
  if (child.localName === "complexType") {
    const name = child.getAttribute("name");
    if (name) complexTypes.set(name, parseComplexType(child));
  }
}

for (const child of elementChildren(schema)) {
  if (child.localName !== "element") continue;
  const name = child.getAttribute("name");
  if (!name) continue;
  const inline = firstChild(child, "complexType");
  if (!name.endsWith("Response")) {
    if (!inline || complexTypes.has(name)) throw new Error(`Expected a unique inline request type for ${name}`);
    complexTypes.set(name, parseComplexType(inline));
    requestElements.add(name);
    continue;
  }
  const operation = name.slice(0, -"Response".length);
  const sequence = inline ? firstChild(inline, "sequence") : undefined;
  const resultElement = sequence
    ? elementChildren(sequence).find((el) => el.getAttribute("name") === `${operation}Result`)
    : undefined;
  const resultType = resultElement ? localTypeName(resultElement.getAttribute("type")) : undefined;
  if (resultType) operations.set(operation, resultType);
}

// Sanity: every operation must have a request element and a known result type.
for (const [operation, resultType] of operations) {
  if (!requestElements.has(operation)) {
    throw new Error(`Operation ${operation} has a Response element but no request element.`);
  }
  if (!complexTypes.has(resultType)) {
    throw new Error(`Operation ${operation} result type ${resultType} is not a declared complexType.`);
  }
}

function parseComplexType(node) {
  const result = { fields: [] };
  const complexContent = firstChild(node, "complexContent");
  const extension = firstChild(complexContent ?? node, "extension");
  if (extension) {
    const base = localTypeName(extension.getAttribute("base"));
    if (base) result.base = base;
  }
  const sequence = firstChild(extension ?? node, "sequence");
  if (sequence) {
    for (const el of elementChildren(sequence)) {
      if (el.localName !== "element") continue;
      const name = el.getAttribute("name");
      if (!name) continue;
      result.fields.push({ name, meta: fieldMeta(el) });
    }
  }
  return result;
}

function fieldMeta(el) {
  const meta = {};
  const maxOccurs = el.getAttribute("maxOccurs");
  if (maxOccurs === "unbounded" || Number.parseInt(maxOccurs ?? "1", 10) > 1) {
    meta.array = true;
  }
  const type = el.getAttribute("type") ?? "";
  const [prefix, local] = type.includes(":") ? type.split(":", 2) : ["", type];
  const isXsd = resolvePrefix(el, prefix) === XSD_NS;
  if (!isXsd && local) {
    meta.complexType = local;
  } else if (NUMBER_TYPES.has(local)) {
    meta.primitive = "number";
  } else if (BOOLEAN_TYPES.has(local)) {
    meta.primitive = "boolean";
  } else {
    meta.primitive = "string";
  }
  return meta;
}

/** Flattens extension base chains so the runtime never resolves inheritance. */
function flattenFields(typeName, seen = new Set()) {
  if (seen.has(typeName)) throw new Error(`Cyclic complexType extension at ${typeName}`);
  seen.add(typeName);
  const type = complexTypes.get(typeName);
  if (!type) return [];
  const baseFields = type.base ? flattenFields(type.base, seen) : [];
  return [...baseFields, ...type.fields];
}

function resolvePrefix(node, prefix) {
  const attribute = prefix === "" ? "xmlns" : `xmlns:${prefix}`;
  for (let current = node; current && current.nodeType === 1; current = current.parentNode) {
    const value = current.getAttribute?.(attribute);
    if (value) return value;
  }
  return undefined;
}

function localTypeName(qname) {
  if (!qname) return undefined;
  const index = qname.indexOf(":");
  return index === -1 ? qname : qname.slice(index + 1);
}

function elementChildren(node) {
  return Array.from(node.childNodes ?? []).filter((child) => child.nodeType === 1);
}

function firstChild(node, localName) {
  return node ? elementChildren(node).find((child) => child.localName === localName) : undefined;
}

function firstDescendant(node, namespace, localName) {
  for (const child of elementChildren(node)) {
    if (child.localName === localName && child.namespaceURI === namespace) return child;
    const found = firstDescendant(child, namespace, localName);
    if (found) return found;
  }
  return undefined;
}

function renderFieldMeta(meta) {
  const parts = [];
  if (meta.array) parts.push("array: true");
  if (meta.complexType) parts.push(`complexType: ${JSON.stringify(meta.complexType)}`);
  if (meta.primitive) parts.push(`primitive: ${JSON.stringify(meta.primitive)}`);
  return `{ ${parts.join(", ")} }`;
}

const sortedTypeNames = [...complexTypes.keys()].sort();
const typeEntries = sortedTypeNames
  .map((typeName) => {
    const fields = flattenFields(typeName)
      .map(({ name, meta }) => `    ${JSON.stringify(name)}: ${renderFieldMeta(meta)},`)
      .join("\n");
    return fields ? `  ${JSON.stringify(typeName)}: {\n${fields}\n  },` : `  ${JSON.stringify(typeName)}: {},`;
  })
  .join("\n");

const operationEntries = [...operations.keys()]
  .sort()
  .map((operation) => `  ${JSON.stringify(operation)}: ${JSON.stringify(operations.get(operation))},`)
  .join("\n");

const output = `/*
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
${typeEntries}
};

/** Operation name -> complex type of its <Op>Result element. */
export const WSFE_OPERATION_RESULT_TYPES: Readonly<Record<string, string>> = {
${operationEntries}
};
`;

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, output, "utf8");
console.log(`Wrote ${outputPath}: ${complexTypes.size} complex types, ${operations.size} operations.`);
