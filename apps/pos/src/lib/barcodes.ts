import { formatCents, formatCentsShort } from "@arca-sdk/core/format";
import type { ProductDiscount } from "@arca-sdk/core/invoice";

/**
 * Barcode resolution shared by the browser (scan → ticket line) and the
 * server (ticket → priced lines), so the price a label carries is derived
 * the same way on both sides and never trusted from the client.
 *
 * Two things happen here:
 *
 * 1. Tolerant lookup of ordinary codes: scanners pad EAN-8/UPC to 13 digits
 *    or drop leading zeros, and short in-store codes ("11111") may have been
 *    printed as a padded EAN with a check digit. `lookupCandidates` lists the
 *    spellings under which the catalog might hold the product.
 *
 * 2. Labels printed by the store's scale (Systel Cuora Max and similar). The
 *    scale prints an EAN-13 built from a 12-character template plus a check
 *    digit, e.g. `200PPPIIII00`: fixed digits, the article's PLU (P), the
 *    total amount (I) or the quantity (C). The catalog stores such an article
 *    under header + PLU (`200209`), which is what the legacy POS did too.
 *
 * 3. Migrating the scale to a new layout while labels printed with the old
 *    one are still on the shelves: both layouts stay active, so
 *    `templateConflict` checks that no label can be read by both with
 *    different results, and `planScaleMigration` keeps the new layout keyed
 *    in the catalog like the old one (`catalogPrefix`). Articles loaded
 *    after the migration may use the new layout's own header instead, so
 *    its labels look up both codes (`catalogPrefixes`), and so do the old
 *    layout's labels while it is active (`labelPrefixes`).
 */

/** A scale label layout, as shown in the scale's "Configuración EAN-13" menu. */
export interface ScaleTemplate {
  /**
   * 12 characters. Digits are fixed; P = PLU, I = importe (total amount),
   * C = cantidad (kg or units); any other letter (S, B, A…) is a digit the
   * POS ignores.
   */
  template: string;
  /** Decimal places the scale prints inside the I field (0–2). */
  amountDecimals: number;
  /** Decimal places inside the C field (0–3; 3 = kg with grams). */
  quantityDecimals: number;
  /**
   * The digits the catalog key starts with, when they are not this layout's
   * own header: a layout that replaced an older one inherits its header so
   * the articles stay under the same code (`200` + PLU) while both print.
   */
  catalogPrefix?: string;
  /**
   * The headers of the layouts a chain of migrations went through after
   * the one `catalogPrefix` comes from. Articles loaded under any of them
   * while its layout printed keep being found by this layout's labels.
   */
  formerHeaders?: string[];
  /**
   * The layout this one was migrated from. While that one is still active
   * the two are one migration in progress, and neither can start another
   * until the old layout is removed.
   */
  replaces?: string;
}

export const TEMPLATE_LENGTH = 12;

/** Why a template is unusable, or undefined when it is fine. */
export function validateScaleTemplate(
  template: ScaleTemplate,
): string | undefined {
  const text = template.template;
  if (text.length !== TEMPLATE_LENGTH) {
    return `La plantilla debe tener ${TEMPLATE_LENGTH} caracteres; el dígito de control lo agrega la balanza.`;
  }
  if (!/^[0-9A-Z]+$/.test(text)) {
    return "La plantilla solo admite dígitos fijos y letras mayúsculas (P, I, C, S, B, A).";
  }
  if (!text.includes("P")) {
    return "La plantilla necesita al menos una P (código PLU del artículo).";
  }
  for (const field of ["P", "I", "C"]) {
    if (!contiguous(text, field)) return `Las ${field} deben ir todas juntas.`;
  }
  if (!isDecimals(template.amountDecimals, 2)) {
    return "Los decimales del importe deben ser 0, 1 o 2.";
  }
  if (!isDecimals(template.quantityDecimals, 3)) {
    return "Los decimales de la cantidad deben estar entre 0 y 3.";
  }
  // Empty is a real value: a layout that starts with P has no header, so a
  // layout migrated from it keys the catalog by the bare PLU.
  if (
    template.catalogPrefix !== undefined &&
    !/^\d*$/.test(template.catalogPrefix)
  ) {
    return "La cabecera del catálogo solo admite dígitos.";
  }
  if (template.formerHeaders?.some((header) => !/^\d*$/.test(header))) {
    return "Las cabeceras anteriores solo admiten dígitos.";
  }
  return undefined;
}

/** The fixed digits before the PLU: what a label's catalog key starts with. */
export function templateHeader(template: ScaleTemplate): string {
  const text = template.template;
  const plu = text.indexOf("P");
  return text.slice(0, plu === -1 ? text.length : plu).replace(/\D/g, "");
}

/** The digits the catalog key starts with: the inherited prefix or the header. */
export function catalogPrefix(template: ScaleTemplate): string {
  return template.catalogPrefix ?? templateHeader(template);
}

/**
 * Every prefix the catalog may key this layout's articles under, in lookup
 * order: the inherited one (articles loaded before the migration), the
 * headers of the layouts migrated through since, and the layout's own
 * header (articles loaded while it prints). Just the header when the
 * layout was never migrated.
 */
export function catalogPrefixes(template: ScaleTemplate): string[] {
  return [
    ...new Set([
      catalogPrefix(template),
      ...(template.formerHeaders ?? []),
      templateHeader(template),
    ]),
  ];
}

/** How many digits the PLU field has. */
export function pluDigits(template: ScaleTemplate): number {
  return template.template.split("P").length - 1;
}

/** A catalog code this layout would produce, for explanations: `200209`. */
export function catalogExample(
  template: ScaleTemplate,
  prefix = catalogPrefix(template),
): string {
  return exampleCode(prefix, pluDigits(template));
}

/** `prefix` + a PLU of `digits` digits, for explanations: `200` + `209`. */
function exampleCode(prefix: string, digits: number): string {
  return prefix + "209".slice(-digits).padStart(digits, "0");
}

/** Every catalog code this layout finds an article under: `210209 o 240209`. */
export function catalogExamples(template: ScaleTemplate): string {
  return catalogPrefixes(template)
    .map((prefix) => catalogExample(template, prefix))
    .join(" o ");
}

/**
 * Every prefix the labels of `template` look an article up under, among
 * the `active` layouts: its own (see catalogPrefixes) and, while another
 * layout replaces it, that one's too. A migration keeps the PLU, so an
 * article loaded under the new layout's own header is the one the old
 * labels name as well, and they find it like the new ones do.
 */
export function labelPrefixes(
  template: ScaleTemplate,
  active: readonly ScaleTemplate[],
): string[] {
  const successor = successorOf(template, active);
  if (
    successor === undefined ||
    validateScaleTemplate(successor) ||
    pluDigits(successor) !== pluDigits(template)
  ) {
    return catalogPrefixes(template);
  }
  return [
    ...new Set([...catalogPrefixes(template), ...catalogPrefixes(successor)]),
  ];
}

/**
 * Whether every scale label of the article with catalog code `barcode`
 * carries its amount: some layout keys the code (one of its prefixes + PLU,
 * `200209`) and every layout that does has I digits. Such an article takes
 * no price of its own, since any label brings one: products.upsertProduct
 * stores it without one and the catalog locks the field. A layout that only
 * prints the weight needs the price per kilo, so one keying the code too
 * (even below an amount layout, or reading other labels) makes the price
 * required.
 */
export function isScaleAmountKey(
  barcode: string,
  templates: readonly ScaleTemplate[],
): boolean {
  const keying = templates.filter(
    (template) => keyingPrefix(barcode, template, templates) !== undefined,
  );
  return (
    keying.length > 0 &&
    keying.every((template) => template.template.includes("I"))
  );
}

/**
 * The other catalog codes of the scale article with code `barcode`: the
 * same PLU under the other prefixes of every layout that keys it (see
 * labelPrefixes), e.g. `240456` for `210456` once 210PPP00IIII was
 * migrated to 240PPPIIIIII. Every label of the article looks up all of
 * them and takes the first the catalog holds, so the article is loaded
 * under only one, and any one serves.
 */
export function scaleTwinCodes(
  barcode: string,
  templates: readonly ScaleTemplate[],
): string[] {
  const twins: string[] = [];
  for (const template of templates) {
    const own = keyingPrefix(barcode, template, templates);
    if (own === undefined) continue;
    const plu = barcode.slice(own.length);
    for (const prefix of labelPrefixes(template, templates)) {
      const twin = prefix + plu;
      if (twin !== barcode && !twins.includes(twin)) twins.push(twin);
    }
  }
  return twins;
}

/**
 * The prefix under which the labels of a valid `template` look up
 * `barcode`, if any (see labelPrefixes).
 */
function keyingPrefix(
  barcode: string,
  template: ScaleTemplate,
  active: readonly ScaleTemplate[],
): string | undefined {
  if (validateScaleTemplate(template)) return undefined;
  const digits = pluDigits(template);
  return labelPrefixes(template, active).find(
    (prefix) =>
      barcode.length === prefix.length + digits &&
      barcode.startsWith(prefix) &&
      /^\d+$/.test(barcode.slice(prefix.length)),
  );
}

/**
 * Whether the article sells only through its scale labels: it has no
 * catalog price (stored as zero, which products.upsertProduct stores for
 * every isScaleAmountKey code and only accepts for one), so every label
 * brings the amount and the bare code can't be rung up.
 */
export function sellsByScaleLabel(product: { unitPriceCents: number }): boolean {
  return product.unitPriceCents === 0;
}

/** The catalog price as the pages list it: "Balanza" when the labels bring it. */
export function catalogPriceText(product: { unitPriceCents: number }): string {
  return sellsByScaleLabel(product)
    ? "Balanza"
    : formatCents(product.unitPriceCents);
}

/** The active layout that was migrated from `template`, if any. */
export function successorOf(
  template: ScaleTemplate,
  active: readonly ScaleTemplate[],
): ScaleTemplate | undefined {
  return active.find((t) => t.replaces === template.template);
}

/**
 * Carries the migration fields of the stored layouts over to a list saved
 * without them. A client that predates the fields drops them from every
 * layout it saves, which would quietly end a migration in progress. The
 * catalog prefix and the former headers are never cleared on purpose, so
 * they always come back; the link comes back while the layout it points at
 * is still in the list, since the client only clears it together with that
 * old layout.
 */
export function preserveMigrationFields(
  stored: readonly ScaleTemplate[],
  incoming: readonly ScaleTemplate[],
): ScaleTemplate[] {
  return incoming.map((template) => {
    const before = stored.find((t) => t.template === template.template);
    if (!before) return template;
    const restored: Partial<ScaleTemplate> = {};
    if (
      template.catalogPrefix === undefined &&
      before.catalogPrefix !== undefined
    ) {
      restored.catalogPrefix = before.catalogPrefix;
    }
    if (
      template.formerHeaders === undefined &&
      before.formerHeaders !== undefined
    ) {
      restored.formerHeaders = before.formerHeaders;
    }
    if (
      template.replaces === undefined &&
      before.replaces !== undefined &&
      incoming.some((t) => t.template === before.replaces)
    ) {
      restored.replaces = before.replaces;
    }
    return { ...template, ...restored };
  });
}

/**
 * Why a list of layouts is not a valid set of migrations, or undefined: a
 * `replaces` link must point at a layout in the same list, since the link
 * is what keeps a pair from being migrated again. The link only goes away
 * with the old layout, so an old layout renamed in place is caught here
 * rather than silently freeing both sides.
 */
export function migrationLinkProblem(
  templates: readonly ScaleTemplate[],
): string | undefined {
  const replaced = new Set<string>();
  for (const template of templates) {
    if (template.replaces === undefined) continue;
    if (template.replaces === template.template) {
      return `${template.template} no puede reemplazarse a sí misma.`;
    }
    if (!templates.some((t) => t.template === template.replaces)) {
      return (
        `${template.template} reemplaza a ${template.replaces}, que ya no está en la lista: ` +
        "una plantilla en migración no se edita, solo se quita cuando no quedan etiquetas viejas."
      );
    }
    // One migration per layout: a second successor would be a chain.
    if (replaced.has(template.replaces)) {
      return `${template.replaces} ya fue migrada a otra plantilla; no puede tener dos.`;
    }
    replaced.add(template.replaces);
  }
  return undefined;
}

/** The active layout `template` was migrated from, if it is still active. */
export function predecessorOf(
  template: ScaleTemplate,
  active: readonly ScaleTemplate[],
): ScaleTemplate | undefined {
  if (template.replaces === undefined) return undefined;
  return active.find((t) => t.template === template.replaces);
}

function contiguous(text: string, letter: string): boolean {
  const first = text.indexOf(letter);
  if (first === -1) return true;
  const last = text.lastIndexOf(letter);
  return !text.slice(first, last + 1).split("").some((c) => c !== letter);
}

function isDecimals(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

/** GS1 check digit of the 12 digits before it (EAN-13) or the 7 (EAN-8). */
export function gs1CheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    // The rightmost digit before the check weighs 3, alternating leftwards.
    const weight = (digits.length - i) % 2 === 1 ? 3 : 1;
    sum += Number(digits[i]) * weight;
  }
  return (10 - (sum % 10)) % 10;
}

function hasValidCheckDigit(code: string): boolean {
  const body = code.slice(0, -1);
  return gs1CheckDigit(body) === Number(code[code.length - 1]);
}

/**
 * The spellings under which the catalog may hold a scanned code, most
 * literal first: as scanned, without leading zeros, zero-padded to 13, and
 * (for a valid EAN-13/EAN-8) without its check digit, since a short in-store
 * code printed as an EAN comes back padded and with a check digit appended.
 */
export function lookupCandidates(code: string): string[] {
  const candidates: string[] = [];
  const add = (candidate: string) => {
    if (candidate !== "" && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };
  add(code);
  if (!/^\d+$/.test(code)) return candidates;
  add(code.replace(/^0+/, ""));
  if (code.length < 13) add(code.padStart(13, "0"));
  if ((code.length === 13 || code.length === 8) && hasValidCheckDigit(code)) {
    const body = code.slice(0, -1);
    add(body);
    add(body.replace(/^0+/, ""));
  }
  return candidates;
}

/** What a scale label encodes once matched against a template. */
export interface ScaleScan {
  template: ScaleTemplate;
  /**
   * The barcodes the catalog may store the article under, in lookup order:
   * each prefix the layout's labels look up + PLU (see labelPrefixes). Just
   * header + PLU for a layout that was never migrated.
   */
  catalogBarcodes: string[];
  /** The label's total, in cents, when the template has an I field. */
  amountCents?: number;
  /** The label's quantity (kg or units) when the template has a C field. */
  quantity?: number;
}

/**
 * Matches a 13-digit code with a valid check digit against the templates,
 * first match wins. Invalid templates are skipped rather than failing every
 * scan.
 */
export function parseScaleBarcode(
  code: string,
  templates: readonly ScaleTemplate[],
): ScaleScan | undefined {
  if (!/^\d{13}$/.test(code) || !hasValidCheckDigit(code)) return undefined;
  for (const template of templates) {
    if (validateScaleTemplate(template)) continue;
    const scan = matchTemplate(
      code,
      template,
      labelPrefixes(template, templates),
    );
    if (scan) return scan;
  }
  return undefined;
}

/**
 * How `template` reads `code`, looking the article up under `prefixes`:
 * the layout's own, unless the scan knows the other active layouts.
 */
function matchTemplate(
  code: string,
  template: ScaleTemplate,
  prefixes = catalogPrefixes(template),
): ScaleScan | undefined {
  let plu = "";
  let amount = "";
  let quantity = "";
  for (let i = 0; i < TEMPLATE_LENGTH; i++) {
    const expected = template.template[i]!;
    const digit = code[i]!;
    if (/\d/.test(expected)) {
      if (expected !== digit) return undefined;
    } else if (expected === "P") plu += digit;
    else if (expected === "I") amount += digit;
    else if (expected === "C") quantity += digit;
  }
  // Only the fixed digits before the PLU (or the inherited ones) key the catalog.
  const scan: ScaleScan = {
    template,
    catalogBarcodes: prefixes.map((prefix) => prefix + plu),
  };
  if (amount !== "") {
    scan.amountCents = Number(amount) * 10 ** (2 - template.amountDecimals);
  }
  if (quantity !== "") {
    scan.quantity = Number(quantity) / 10 ** template.quantityDecimals;
  }
  return scan;
}

/** A label two layouts both accept but read differently. */
export interface TemplateConflict {
  /** The 13-digit label, check digit included. */
  code: string;
  /** What each layout makes of it, in the order they were passed. */
  first: ScaleScan;
  second: ScaleScan;
}

/**
 * Digits to fill the free positions of a witness label with. Two labels
 * built from one pattern read the same under two layouts only when the
 * fields sit in the same place, unless the fields are a whole period apart
 * (9 with the first pattern); the second pattern has period 5, so no shift
 * under 12 fools both.
 */
const WITNESS_FILLS = ["123456789123", "135791357913", "246813579024"];

/**
 * Whether a label printed by either layout could be read by the other with
 * a different result, with an example label when so. Layouts that disagree
 * on some fixed digit never match the same label; layouts that only differ
 * in digits the POS ignores read every shared label alike. Anything else is
 * a collision: with both active, first match wins and the loser's labels
 * come out as another article or another price.
 */
export function templateConflict(
  a: ScaleTemplate,
  b: ScaleTemplate,
): TemplateConflict | undefined {
  if (validateScaleTemplate(a) || validateScaleTemplate(b)) return undefined;
  const fixedA = fixedDigits(a);
  const fixedB = fixedDigits(b);
  for (let i = 0; i < TEMPLATE_LENGTH; i++) {
    const digitA = fixedA[i];
    const digitB = fixedB[i];
    if (digitA !== undefined && digitB !== undefined && digitA !== digitB) {
      return undefined;
    }
  }
  for (const fill of WITNESS_FILLS) {
    let body = "";
    for (let i = 0; i < TEMPLATE_LENGTH; i++) {
      body += fixedA[i] ?? fixedB[i] ?? fill[i]!;
    }
    const code = body + gs1CheckDigit(body);
    const first = matchTemplate(code, a)!;
    const second = matchTemplate(code, b)!;
    if (!sameReading(first, second)) return { code, first, second };
  }
  return undefined;
}

/** Each position's fixed digit, or undefined where the layout has a field. */
function fixedDigits(template: ScaleTemplate): (string | undefined)[] {
  return template.template
    .split("")
    .map((char) => (/\d/.test(char) ? char : undefined));
}

/**
 * The whole list of codes counts: a migrated layout also looks up its own
 * header, which a layout taking its labels first never would.
 */
function sameReading(a: ScaleScan, b: ScaleScan): boolean {
  return (
    a.catalogBarcodes.join() === b.catalogBarcodes.join() &&
    a.amountCents === b.amountCents &&
    a.quantity === b.quantity
  );
}

/** A reading in words, for explanations: `artículo 200450 a $ 7.891`. */
export function describeScan(scan: ScaleScan): string {
  let text = `artículo ${scan.catalogBarcodes.join(" o ")}`;
  if (scan.amountCents !== undefined) {
    text += ` a ${formatCentsShort(scan.amountCents)}`;
  }
  if (scan.quantity !== undefined) {
    text += ` × ${formatQuantity(scan.quantity, scan.template.quantityDecimals)}`;
  }
  return text;
}

/** The pairs of active layouts that collide, for the settings page. */
export function templateConflicts(
  templates: readonly ScaleTemplate[],
): TemplateConflict[] {
  const conflicts: TemplateConflict[] = [];
  for (let i = 0; i < templates.length; i++) {
    for (let j = i + 1; j < templates.length; j++) {
      const conflict = templateConflict(templates[i]!, templates[j]!);
      if (conflict) conflicts.push(conflict);
    }
  }
  return conflicts;
}

/**
 * The outcome of changing the scale from one layout to another while
 * labels printed with the old one are still around:
 *
 * - `compatible`: both layouts can stay active; the new one is `template`,
 *   keyed in the catalog like the old one.
 * - `reprint`: the new layout collides only with the one it replaces, so it
 *   can be used once every old label is reprinted and the old layout is
 *   dropped.
 * - `incompatible`: it collides with another active layout, on a label or
 *   on the catalog codes its own header adds; no reprinting of the old one
 *   helps.
 * - `invalid`: the new layout itself is unusable, would change the codes
 *   the catalog is loaded with, or `from` is already in a migration.
 */
export type ScaleMigration =
  | { kind: "compatible"; template: ScaleTemplate }
  | { kind: "reprint"; template: ScaleTemplate; problem: string }
  | { kind: "incompatible"; template: ScaleTemplate; problem: string }
  | { kind: "invalid"; problem: string };

/**
 * Checks whether the scale can move from `from` to `to` without touching
 * the labels already printed, given every layout in `active` (which
 * includes `from`). The new layout inherits the old one's catalog prefix
 * when its own header differs, so the articles keep their codes, and the
 * old one's other prefixes (`formerHeaders`), so the articles loaded under
 * the old header keep theirs; it points back at the old one (`replaces`).
 * One migration per layout at a time: a layout already paired with its
 * successor or predecessor cannot move again until the old layout is
 * removed.
 */
export function planScaleMigration(
  from: ScaleTemplate,
  to: ScaleTemplate,
  active: readonly ScaleTemplate[],
): ScaleMigration {
  const successor = successorOf(from, active);
  if (successor) {
    return {
      kind: "invalid",
      problem: `${from.template} ya fue migrada a ${successor.template}; quitá una de las dos antes de migrar otra vez.`,
    };
  }
  const predecessor = predecessorOf(from, active);
  if (predecessor) {
    return {
      kind: "invalid",
      problem: `${from.template} reemplaza a ${predecessor.template}; hasta que no quites esa plantilla no se puede volver a migrar.`,
    };
  }
  const problem = validateScaleTemplate(to);
  if (problem) return { kind: "invalid", problem };
  if (active.some((t) => t.template === to.template)) {
    return { kind: "invalid", problem: "Esa plantilla ya está cargada." };
  }
  const oldDigits = pluDigits(from);
  const newDigits = pluDigits(to);
  if (oldDigits !== newDigits) {
    return {
      kind: "invalid",
      problem:
        `El PLU pasa de ${oldDigits} a ${newDigits} dígitos: los artículos ` +
        `están cargados en el catálogo con ${oldDigits} (${catalogExamples(from)}) ` +
        "y habría que volver a cargarlos.",
    };
  }
  const prefix = catalogPrefix(from);
  const header = templateHeader(to);
  const formerHeaders = catalogPrefixes(from).filter(
    (former) => former !== prefix && former !== header,
  );
  const {
    catalogPrefix: _own,
    formerHeaders: _former,
    replaces: _link,
    ...bare
  } = to;
  const template: ScaleTemplate = {
    ...bare,
    ...(prefix === header ? {} : { catalogPrefix: prefix }),
    ...(formerHeaders.length === 0 ? {} : { formerHeaders }),
    replaces: from.template,
  };
  // The new header adds catalog codes of its own (see catalogPrefixes); if
  // another layout keys them too, these labels would sell its articles.
  if (!catalogPrefixes(from).includes(header)) {
    for (const other of active) {
      if (other.template === from.template || validateScaleTemplate(other)) {
        continue;
      }
      const shared = catalogPrefixes(other)
        .map((prefix) =>
          sharedPrefix(header, newDigits, prefix, pluDigits(other)),
        )
        .find((prefix) => prefix !== undefined);
      if (shared === undefined) continue;
      const example = exampleCode(
        shared,
        header.length + newDigits - shared.length,
      );
      return {
        kind: "incompatible",
        template,
        problem:
          `Con la cabecera ${header} los artículos nuevos irían con códigos como ` +
          `${example}, que también usa ${other.template}: ` +
          "una etiqueta podría cobrar un artículo de la otra. Elegí una plantilla con otra cabecera.",
      };
    }
  }
  let reprint: string | undefined;
  for (const other of active) {
    const conflict = templateConflict(other, template);
    if (!conflict) continue;
    const example =
      `la etiqueta ${conflict.code} se lee como ${describeScan(conflict.first)} ` +
      `con ${other.template} y como ${describeScan(conflict.second)} con ${to.template}`;
    if (other.template === from.template) {
      reprint =
        `Se confunde con las etiquetas ya impresas con ${from.template}: ${example}. ` +
        "Para usarla hay que reemplazar la plantilla anterior y reimprimir todas sus etiquetas.";
      continue;
    }
    return {
      kind: "incompatible",
      template,
      problem:
        `Se confunde con las etiquetas de ${other.template}: ${example}. ` +
        "Elegí una plantilla con algún dígito fijo distinto en una posición donde esa también tenga un dígito fijo.",
    };
  }
  if (reprint) return { kind: "reprint", template, problem: reprint };
  return { kind: "compatible", template };
}

/**
 * When some code is both prefix `a` + `aDigits` digits and `b` + `bDigits`,
 * the longer of the two prefixes, which every such code starts with.
 */
function sharedPrefix(
  a: string,
  aDigits: number,
  b: string,
  bDigits: number,
): string | undefined {
  if (a.length + aDigits !== b.length + bDigits) return undefined;
  if (a.startsWith(b)) return a;
  if (b.startsWith(a)) return b;
  return undefined;
}

/** The catalog fields a scan needs; satisfied by `Doc<"products">`. */
export interface CatalogProduct {
  barcode: string;
  name: string;
  unitPriceCents: number;
  discount?: ProductDiscount;
  /** The promotion `discount` came from, if any (see promotions.ts). */
  promotionId?: string;
  globalDiscountApplies?: boolean;
  promotionGlobalDiscountApplies?: boolean;
}

/** Every barcode worth fetching to resolve `code`, plus its scale reading. */
export function scanLookup(
  code: string,
  templates: readonly ScaleTemplate[],
): { barcodes: string[]; scale?: ScaleScan } {
  const barcodes = lookupCandidates(code);
  const scale = parseScaleBarcode(code, templates);
  for (const barcode of scale?.catalogBarcodes ?? []) {
    if (!barcodes.includes(barcode)) barcodes.push(barcode);
  }
  return { barcodes, scale };
}

/**
 * Picks the product behind a scan out of the fetched candidates: a literal
 * (or padded/stripped) match beats a scale reading, so a genuine EAN-13 that
 * happens to start with a scale header still sells as itself.
 */
export function resolveScan<P extends CatalogProduct>(
  code: string,
  templates: readonly ScaleTemplate[],
  found: readonly P[] | ReadonlyMap<string, P>,
): { product: P; scale?: ScaleScan } | undefined {
  // Checkout resolves a whole cart against one index. Single scans can
  // still pass the short list fetched for just that barcode.
  const byBarcode = "get" in found
    ? found
    : new Map(found.map((product) => [product.barcode, product]));
  for (const candidate of lookupCandidates(code)) {
    const product = byBarcode.get(candidate);
    if (product) return { product };
  }
  const scale = parseScaleBarcode(code, templates);
  for (const barcode of scale?.catalogBarcodes ?? []) {
    const product = byBarcode.get(barcode);
    if (product) return { product, scale };
  }
  return undefined;
}

/**
 * The ticket line for a resolved scan. An ordinary product is the line
 * itself. A scale label becomes a line keyed by the label's full code (two
 * identical labels merge, two different weights stay apart) whose price is
 * the label's amount, or the catalog price per kg × the label's quantity.
 * Only a percentage discount survives: a fixed sale price or an NxM promo
 * has no meaning for a price the scale already computed (and with it go
 * the promotion it came from and that promotion's whole-ticket opt-out).
 * repriceLines in cart.ts applies the same rule when the promotions change
 * under an open ticket. An article without a catalog price
 * (sellsByScaleLabel) is only sold through a label: its bare code or a
 * name hit is refused instead of ringing up $0.
 */
export function scannedLine<P extends CatalogProduct>(
  code: string,
  product: P,
  scale: ScaleScan | undefined,
): P & { productBarcode?: string } {
  if (!scale) {
    if (sellsByScaleLabel(product)) {
      throw new Error(
        `«${product.name}» no tiene precio en el catálogo: se cobra escaneando la etiqueta de la balanza.`,
      );
    }
    return product;
  }
  const { quantity, amountCents } = scale;
  const unitPriceCents =
    amountCents ??
    (quantity === undefined
      ? product.unitPriceCents
      : Math.round(product.unitPriceCents * quantity));
  if (!Number.isInteger(unitPriceCents) || unitPriceCents <= 0) {
    throw new Error(`La etiqueta ${code} no tiene un importe válido.`);
  }
  const name =
    quantity === undefined
      ? product.name
      : `${product.name} · ${formatQuantity(quantity, scale.template.quantityDecimals)}`;
  return {
    ...product,
    productBarcode: product.barcode,
    barcode: code,
    name,
    unitPriceCents,
    discount: keptOnScaleLabel(product.discount) ? product.discount : undefined,
    promotionId: keptOnScaleLabel(product.discount)
      ? product.promotionId
      : undefined,
    promotionGlobalDiscountApplies: keptOnScaleLabel(product.discount)
      ? product.promotionGlobalDiscountApplies
      : undefined,
  };
}

/**
 * Whether a discount survives on a scale label's line: only a percentage
 * does (see scannedLine). An article without a price sells through its
 * labels alone, so it takes no other kind of promotion.
 */
export function keptOnScaleLabel(
  discount: ProductDiscount | undefined,
): boolean {
  return discount?.kind === "percent";
}

function formatQuantity(quantity: number, decimals: number): string {
  const unit = decimals > 0 ? "kg" : "u";
  return `${quantity.toLocaleString("es-AR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${unit}`;
}
