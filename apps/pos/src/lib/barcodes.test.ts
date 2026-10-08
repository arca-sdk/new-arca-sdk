import { describe, expect, it } from "vitest";
import {
  catalogExample,
  catalogExamples,
  catalogPrefixes,
  catalogPriceText,
  describeScan,
  gs1CheckDigit,
  isScaleAmountKey,
  keptOnScaleLabel,
  labelPrefixes,
  lookupCandidates,
  migrationLinkProblem,
  parseScaleBarcode,
  planScaleMigration,
  predecessorOf,
  preserveMigrationFields,
  resolveScan,
  scaleTwinCodes,
  scanLookup,
  scannedLine,
  sellsByScaleLabel,
  successorOf,
  templateConflict,
  templateConflicts,
  validateScaleTemplate,
  type ScaleTemplate,
} from "./barcodes.ts";

/** The store's Cuora Max layouts: header 200/210, 3-digit PLU, 4-digit amount in whole pesos. */
const weighed: ScaleTemplate = { template: "200PPPIIII00", amountDecimals: 0, quantityDecimals: 0 };
const unit: ScaleTemplate = { template: "210PPPIIII00", amountDecimals: 0, quantityDecimals: 0 };
/** Systel factory layout: 4-digit PLU, 6-digit amount in cents. */
const factory: ScaleTemplate = { template: "20PPPPIIIIII", amountDecimals: 2, quantityDecimals: 0 };
/** A weight label: 4-digit PLU, 5-digit quantity in grams. */
const byWeight: ScaleTemplate = { template: "27PPPPCCCCC0", amountDecimals: 0, quantityDecimals: 3 };
/** The store's next layout: 6-digit amount, still keyed 200 + PLU in the catalog. */
const widened: ScaleTemplate = {
  template: "22PPPIIIIIII",
  amountDecimals: 0,
  quantityDecimals: 0,
  catalogPrefix: "200",
};

/** Appends the EAN-13 check digit to a 12-digit body. */
const ean13 = (body: string) => body + gs1CheckDigit(body);

const almendra = { barcode: "210232", name: "ALMENDRA", unitPriceCents: 100 };
const honey = { barcode: "11111", name: "MIEL 250G MENONITAS", unitPriceCents: 400_000 };

describe("gs1CheckDigit", () => {
  it("matches real EAN-13 and EAN-8 codes", () => {
    expect(gs1CheckDigit("779058019570")).toBe(0);
    expect(gs1CheckDigit("400638133393")).toBe(1);
    expect(gs1CheckDigit("9638507")).toBe(4);
  });
});

describe("validateScaleTemplate", () => {
  it("accepts the store's layouts and the factory one", () => {
    for (const t of [weighed, unit, factory, byWeight]) {
      expect(validateScaleTemplate(t)).toBeUndefined();
    }
  });

  it("rejects wrong length, missing PLU, split fields and bad decimals", () => {
    expect(validateScaleTemplate({ ...unit, template: "210PPPIIII" })).toMatch(/12 caracteres/);
    expect(validateScaleTemplate({ ...unit, template: "210000IIII00" })).toMatch(/una P/);
    expect(validateScaleTemplate({ ...unit, template: "2P0PPIIII000" })).toMatch(/P deben ir/);
    expect(validateScaleTemplate({ ...unit, template: "210pppiiii00" })).toMatch(/mayúsculas/);
    expect(validateScaleTemplate({ ...unit, amountDecimals: 3 })).toMatch(/importe/);
    expect(validateScaleTemplate({ ...unit, quantityDecimals: 4 })).toMatch(/cantidad/);
    expect(validateScaleTemplate({ ...unit, catalogPrefix: "20A" })).toMatch(/cabecera/);
    expect(validateScaleTemplate({ ...unit, formerHeaders: ["22", "2A"] })).toMatch(/cabeceras anteriores/);
    expect(validateScaleTemplate({ ...unit, formerHeaders: ["22", ""] })).toBeUndefined();
  });
});

describe("parseScaleBarcode", () => {
  it("reads header, PLU and whole-peso amount from the store's layout", () => {
    // PLU 232, $3.450, fixed 00, then the check digit.
    const scan = parseScaleBarcode(ean13("210232345000"), [weighed, unit]);
    expect(scan).toMatchObject({ template: unit, catalogBarcodes: ["210232"], amountCents: 345_000 });
    expect(scan?.quantity).toBeUndefined();
  });

  it("reads the factory layout with two decimals", () => {
    const scan = parseScaleBarcode(ean13("200261001363"), [factory]);
    expect(scan).toMatchObject({ catalogBarcodes: ["200261"], amountCents: 1363 });
  });

  it("reads a quantity field in grams", () => {
    const scan = parseScaleBarcode(ean13("27012300250" + "0"), [byWeight]);
    expect(scan).toMatchObject({ catalogBarcodes: ["270123"], quantity: 0.25 });
    expect(scan?.amountCents).toBeUndefined();
  });

  it("rejects codes with a wrong check digit, wrong fixed digits or wrong length", () => {
    const body = "210232345000";
    const wrongCheck = body + ((gs1CheckDigit(body) + 1) % 10);
    expect(parseScaleBarcode(wrongCheck, [unit])).toBeUndefined();
    expect(parseScaleBarcode(ean13("220232345000"), [weighed, unit])).toBeUndefined();
    expect(parseScaleBarcode(ean13("210232345001"), [unit])).toBeUndefined();
    expect(parseScaleBarcode("210232", [unit])).toBeUndefined();
  });

  it("skips an invalid template instead of failing the scan", () => {
    const broken: ScaleTemplate = { template: "PPP", amountDecimals: 0, quantityDecimals: 0 };
    expect(parseScaleBarcode(ean13("210232345000"), [broken, unit])?.catalogBarcodes).toEqual(["210232"]);
  });

  it("keys a migrated layout's labels by the inherited catalog prefix, then its own header", () => {
    // PLU 232, $12.345 in the widened layout: same article as 200232, or
    // 22232 when it was loaded after the migration.
    const scan = parseScaleBarcode(ean13("222320012345"), [weighed, widened]);
    expect(scan).toMatchObject({ template: widened, catalogBarcodes: ["200232", "22232"], amountCents: 1_234_500 });
    expect(catalogExample(widened)).toBe("200209");
    expect(catalogExample(factory)).toBe("200209");
    expect(catalogExamples(widened)).toBe("200209 o 22209");
    expect(catalogExamples(factory)).toBe("200209");
  });

  it("keys a layout through a chain of migrations by every header it went through", () => {
    const third: ScaleTemplate = { ...widened, template: "23PPPIIIIIII", formerHeaders: ["22"] };
    expect(catalogPrefixes(third)).toEqual(["200", "22", "23"]);
    expect(parseScaleBarcode(ean13("232320012345"), [third])?.catalogBarcodes).toEqual([
      "200232", "22232", "23232",
    ]);
    // Back to the original header: nothing repeats.
    const back: ScaleTemplate = { template: "200PPPIIIII1", amountDecimals: 0, quantityDecimals: 0, formerHeaders: ["22"] };
    expect(catalogPrefixes(back)).toEqual(["200", "22"]);
  });
});

describe("templateConflict", () => {
  it("clears layouts that disagree on a fixed digit", () => {
    expect(templateConflict(weighed, unit)).toBeUndefined();
    expect(templateConflict(weighed, widened)).toBeUndefined();
    expect(templateConflict(unit, widened)).toBeUndefined();
    expect(templateConflicts([weighed, unit, widened])).toEqual([]);
  });

  it("clears layouts that read every shared label alike", () => {
    // The last two digits are ignored instead of fixed: same article, same amount.
    const loose: ScaleTemplate = { ...weighed, template: "200PPPIIIISS" };
    expect(templateConflict(weighed, loose)).toBeUndefined();
  });

  it("finds a label that a wider amount field reads as another price", () => {
    const sixDigits: ScaleTemplate = { ...weighed, template: "200PPPIIIIII" };
    const conflict = templateConflict(weighed, sixDigits);
    expect(conflict).toBeDefined();
    expect(parseScaleBarcode(conflict!.code, [weighed])).toEqual(conflict!.first);
    expect(parseScaleBarcode(conflict!.code, [sixDigits])).toEqual(conflict!.second);
    expect(conflict!.first.catalogBarcodes).toEqual(conflict!.second.catalogBarcodes);
    expect(conflict!.first.amountCents).not.toBe(conflict!.second.amountCents);
  });

  it("finds a label that a shifted PLU reads as another article", () => {
    // Same header digits "20": an old label for PLU xy0 is a new label for PLU 0xy.
    const shifted: ScaleTemplate = { ...weighed, template: "20PPP0IIIIII" };
    const conflict = templateConflict(weighed, shifted);
    expect(conflict).toBeDefined();
    expect(conflict!.code).toMatch(/^200..0....00.$/);
    expect(conflict!.first.catalogBarcodes).not.toEqual(conflict!.second.catalogBarcodes);
  });

  it("clears a wider layout that reads the store's labels alike, but not with other decimals", () => {
    // 20 + PLU 0456 is the same code as 200 + PLU 456, and cents ending in
    // 00 are the same whole pesos, so the factory layout is a superset.
    expect(templateConflict(weighed, factory)).toBeUndefined();
    expect(templateConflicts([weighed, unit, factory])).toEqual([]);
    const wholePesos: ScaleTemplate = { ...factory, amountDecimals: 0 };
    const conflict = templateConflict(weighed, wholePesos)!;
    expect(conflict.first.catalogBarcodes).toEqual(conflict.second.catalogBarcodes);
    expect(conflict.second.amountCents).toBe(conflict.first.amountCents! * 100);
  });

  it("finds a collision when only the decimals differ", () => {
    const cents: ScaleTemplate = { ...weighed, amountDecimals: 2 };
    const conflict = templateConflict(weighed, cents)!;
    expect(conflict.first.amountCents).toBe(conflict.second.amountCents! * 100);
  });

  it("describes a reading for the explanation", () => {
    const plain = (text: string) => text.replace(/\u00a0/g, " ");
    expect(plain(describeScan(parseScaleBarcode(ean13("210232345000"), [unit])!))).toBe(
      "artículo 210232 a $ 3.450",
    );
    expect(plain(describeScan(parseScaleBarcode(ean13("270123002500"), [byWeight])!))).toBe(
      "artículo 270123 × 0,250 kg",
    );
    expect(plain(describeScan(parseScaleBarcode(ean13("222320012345"), [widened])!))).toBe(
      "artículo 200232 o 22232 a $ 12.345",
    );
  });
});

describe("planScaleMigration", () => {
  const active = [weighed, unit];

  it("accepts a layout with a different header and keeps the catalog prefix", () => {
    const to: ScaleTemplate = { template: "22PPPIIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(weighed, to, active)).toEqual({
      kind: "compatible",
      template: { ...to, catalogPrefix: "200", replaces: "200PPPIIII00" },
    });
  });

  it("drops the prefix when the new header is the old one", () => {
    const to: ScaleTemplate = { template: "200PPPIIIIS0", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(weighed, to, active)).toEqual({
      kind: "compatible",
      template: { ...to, replaces: "200PPPIIII00" },
    });
  });

  it("carries an inherited prefix and the old header through a later migration", () => {
    const to: ScaleTemplate = { template: "23PPPIIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(widened, to, [unit, widened]);
    expect(plan).toEqual({
      kind: "compatible",
      template: { ...to, catalogPrefix: "200", formerHeaders: ["22"], replaces: "22PPPIIIIIII" },
    });
    // Articles loaded under 200, 22 or 23 are all found by the new labels.
    const migrated = (plan as { template: ScaleTemplate }).template;
    expect(catalogPrefixes(migrated)).toEqual(["200", "22", "23"]);
    // A migration back to an earlier header keeps the others, once each.
    const back: ScaleTemplate = { template: "200PPPIIIII1", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(migrated, back, [unit, migrated])).toEqual({
      kind: "compatible",
      template: { ...back, formerHeaders: ["22", "23"], replaces: "23PPPIIIIIII" },
    });
  });

  it("asks for a reprint when the old layout reads every new label too", () => {
    // The old layout ignores the second digit, so it takes the new labels
    // first and would never look up the articles loaded under 210.
    const loose: ScaleTemplate = { template: "2S0PPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const to: ScaleTemplate = { template: "210PPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(loose, to, [loose]);
    expect(plan.kind).toBe("reprint");
    expect(plan).toMatchObject({ template: { ...to, catalogPrefix: "20" } });
  });

  it("allows one migration per layout while the pair is active", () => {
    const migrated: ScaleTemplate = { ...widened, replaces: weighed.template };
    const pair = [weighed, migrated, unit];
    expect(successorOf(weighed, pair)).toBe(migrated);
    expect(predecessorOf(migrated, pair)).toBe(weighed);
    expect(successorOf(unit, pair)).toBeUndefined();
    const next: ScaleTemplate = { template: "24PPPIIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(weighed, next, pair)).toMatchObject({
      kind: "invalid",
      problem: expect.stringMatching(/ya fue migrada a 22PPPIIIIIII/),
    });
    expect(planScaleMigration(migrated, next, pair)).toMatchObject({
      kind: "invalid",
      problem: expect.stringMatching(/reemplaza a 200PPPIIII00/),
    });
    // Once the old layout is gone, the new one is free to move again.
    expect(predecessorOf(migrated, [migrated, unit])).toBeUndefined();
    expect(planScaleMigration(migrated, next, [migrated, unit]).kind).toBe("compatible");
  });

  it("restores the migration fields a client that predates them drops", () => {
    const migrated: ScaleTemplate = { ...widened, replaces: weighed.template };
    const stored = [weighed, migrated, unit];
    const plain: ScaleTemplate = { template: widened.template, amountDecimals: 0, quantityDecimals: 0 };
    // The pair is still there: both the prefix and the link come back.
    expect(preserveMigrationFields(stored, [weighed, plain, unit])).toEqual(stored);
    // The old layout is gone: the prefix stays, the link goes with it.
    expect(preserveMigrationFields(stored, [plain, unit])).toEqual([widened, unit]);
    // Layouts the store never had are left alone.
    const fresh: ScaleTemplate = { template: "24PPPIIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    expect(preserveMigrationFields(stored, [weighed, migrated, fresh])).toEqual([weighed, migrated, fresh]);
    // The headers of a chain of migrations come back too.
    const chained: ScaleTemplate = { ...fresh, catalogPrefix: "200", formerHeaders: ["22"] };
    expect(preserveMigrationFields([chained, unit], [fresh, unit])).toEqual([chained, unit]);
  });

  it("rejects a link to a layout that is not in the list", () => {
    const migrated: ScaleTemplate = { ...widened, replaces: weighed.template };
    expect(migrationLinkProblem([weighed, migrated, unit])).toBeUndefined();
    // The old layout removed for good: the link goes with it.
    expect(migrationLinkProblem([{ ...widened }, unit])).toBeUndefined();
    // The old layout renamed in place would free both sides.
    const renamed: ScaleTemplate = { ...weighed, template: "230PPPIIII00" };
    expect(migrationLinkProblem([renamed, migrated, unit])).toMatch(/reemplaza a 200PPPIIII00, que ya no está/);
    expect(migrationLinkProblem([{ ...unit, replaces: unit.template }])).toMatch(/a sí misma/);
    // Two successors of the same layout would be two migrations at once.
    const second: ScaleTemplate = { template: "24PPPIIIIIII", amountDecimals: 0, quantityDecimals: 0, replaces: weighed.template };
    expect(migrationLinkProblem([weighed, migrated, second])).toMatch(/200PPPIIII00 ya fue migrada a otra/);
  });

  it("keeps an empty prefix when the old layout had no header", () => {
    const bare: ScaleTemplate = { template: "PPPIIIIII000", amountDecimals: 0, quantityDecimals: 0 };
    const to: ScaleTemplate = { template: "22PPPIIIII01", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(bare, to, [bare]);
    expect(plan).toEqual({
      kind: "compatible",
      template: { ...to, catalogPrefix: "", replaces: "PPPIIIIII000" },
    });
    const migrated = (plan as { template: ScaleTemplate }).template;
    expect(parseScaleBarcode(ean13("222321234501"), [migrated])?.catalogBarcodes).toEqual(["232", "22232"]);
  });

  it("asks for a reprint when the new layout only collides with the old one", () => {
    const to: ScaleTemplate = { template: "200PPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(weighed, to, active);
    expect(plan.kind).toBe("reprint");
    expect(plan).toMatchObject({ template: to });
    expect((plan as { problem: string }).problem).toMatch(/reimprimir/);
    expect((plan as { problem: string }).problem).toMatch(/200PPPIIII00/);
  });

  it("rejects a layout that collides with another active one", () => {
    // Header "21": a 210 label for PLU xy0 reads as PLU 0xy under this layout.
    const to: ScaleTemplate = { template: "21PPP0IIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(weighed, to, active);
    expect(plan.kind).toBe("incompatible");
    expect((plan as { problem: string }).problem).toMatch(/210PPPIIII00/);
  });

  it("rejects a new header whose catalog codes another active layout keys", () => {
    // 240PPPIIIIII came from a 220 layout, so its articles are 220 + PLU:
    // a 220 header would sell them with these labels.
    const other: ScaleTemplate = { template: "240PPPIIIIII", amountDecimals: 0, quantityDecimals: 0, catalogPrefix: "220" };
    const from: ScaleTemplate = { template: "210PPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const to: ScaleTemplate = { template: "220PPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(from, to, [other, from]);
    expect(plan.kind).toBe("incompatible");
    expect((plan as { problem: string }).problem).toMatch(/220209, que también usa 240PPPIIIIII/);
    // Its own header too, and a wider PLU under a shorter header.
    expect(planScaleMigration(from, { ...to, template: "240PPPIIIII0" }, [other, from]).kind).toBe("incompatible");
    const wide: ScaleTemplate = { template: "23PPPPIIIIII", amountDecimals: 2, quantityDecimals: 0 };
    expect(planScaleMigration(from, { ...to, template: "230PPPIIIIII" }, [wide, from]).kind).toBe("incompatible");
    // A shorter header than the other layout's: the example starts with the longer one.
    const narrow: ScaleTemplate = { template: "23PPIIIIIII0", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(from, { ...to, template: "2PPPIIIIIII1" }, [narrow, from])).toMatchObject({
      kind: "incompatible",
      problem: expect.stringMatching(/códigos como 2309, que también usa 23PPIIIIIII0/),
    });
    // Codes of another length never meet: 2 + 5 digits against 23 + 3.
    const longer: ScaleTemplate = { template: "2PPPPPIIIII1", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(from, { ...to, template: "23PPPIIIIII0" }, [longer, from]).kind).toBe("compatible");
  });

  it("rejects a layout that changes the PLU width or duplicates an active one", () => {
    const to: ScaleTemplate = { template: "22PPPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    expect(planScaleMigration(weighed, to, active)).toMatchObject({
      kind: "invalid",
      problem: expect.stringMatching(/PLU pasa de 3 a 4/),
    });
    expect(planScaleMigration(weighed, unit, active)).toMatchObject({
      kind: "invalid",
      problem: expect.stringMatching(/ya está cargada/),
    });
    expect(planScaleMigration(weighed, { ...unit, template: "22PPP" }, active)).toMatchObject({
      kind: "invalid",
      problem: expect.stringMatching(/12 caracteres/),
    });
  });
});

describe("lookupCandidates", () => {
  it("tries the code as scanned, unpadded, padded and without its check digit", () => {
    expect(lookupCandidates("11111")).toEqual(["11111", "0000000011111"]);
    // Padded but no valid check digit: nothing to strip.
    expect(lookupCandidates("0000000011111")).toEqual(["0000000011111", "11111"]);
    const printed = ean13("000000011111"); // "11111" printed as a padded EAN-13
    expect(lookupCandidates(printed)).toEqual([
      printed, printed.replace(/^0+/, ""), "000000011111", "11111",
    ]);
    expect(lookupCandidates("00011111")).toEqual(["00011111", "11111", "0000000011111"]);
  });

  it("does not strip a check digit that is not valid", () => {
    expect(lookupCandidates("7790580195701")).toEqual(["7790580195701"]);
  });

  it("leaves non-numeric codes alone", () => {
    expect(lookupCandidates("ABC-1")).toEqual(["ABC-1"]);
  });
});

describe("resolveScan and scannedLine", () => {
  it("finds a short in-store code that the scanner delivered padded", () => {
    const result = resolveScan("0000000011111", [], [honey]);
    expect(result).toEqual({ product: honey });
    expect(scannedLine("0000000011111", honey, undefined)).toBe(honey);
  });

  it("prices a scale label from its amount and keys the line by the label", () => {
    const code = ean13("210232345000");
    const result = resolveScan(code, [weighed, unit], [almendra]);
    expect(result?.product).toBe(almendra);
    const line = scannedLine(code, almendra, result!.scale);
    expect(line).toMatchObject({
      barcode: code,
      productBarcode: "210232",
      name: "ALMENDRA",
      unitPriceCents: 345_000,
    });
  });

  it("prices a weight label from the catalog price per kg", () => {
    const perKg = { barcode: "270123", name: "NUEZ", unitPriceCents: 2_000_000 };
    const code = ean13("270123002500");
    const result = resolveScan(code, [byWeight], [perKg]);
    const line = scannedLine(code, perKg, result!.scale);
    expect(line.unitPriceCents).toBe(500_000);
    expect(line.name).toBe("NUEZ · 0,250 kg");
  });

  it("finds the articles of a migrated layout under the old header and under its own", () => {
    // The store's move from 210PPP00IIII to 240PPPIIIIII.
    const old: ScaleTemplate = { template: "210PPP00IIII", amountDecimals: 0, quantityDecimals: 0 };
    const to: ScaleTemplate = { template: "240PPPIIIIII", amountDecimals: 0, quantityDecimals: 0 };
    const plan = planScaleMigration(old, to, [old]);
    expect(plan.kind).toBe("compatible");
    const templates = [old, (plan as { template: ScaleTemplate }).template];
    const nuts = { barcode: "240456", name: "NUEZ", unitPriceCents: 0 };
    const catalog = [almendra, nuts];
    // An article loaded before the migration, with an old and a new label.
    expect(resolveScan(ean13("210232001234"), templates, catalog)?.product).toBe(almendra);
    expect(resolveScan(ean13("240232001234"), templates, catalog)?.product).toBe(almendra);
    // An article loaded after it, under the header the new labels print.
    const code = ean13("240456001234");
    expect(scanLookup(code, templates).barcodes).toEqual(expect.arrayContaining(["210456", "240456"]));
    const result = resolveScan(code, templates, catalog);
    expect(result?.product).toBe(nuts);
    expect(scannedLine(code, nuts, result!.scale)).toMatchObject({ productBarcode: "240456", unitPriceCents: 123_400 });
    // The old labels find it too, while their layout is still read: the
    // migration kept the PLU, so it is the article they name.
    const old456 = ean13("210456001234");
    expect(scanLookup(old456, templates).barcodes).toEqual(expect.arrayContaining(["210456", "240456"]));
    expect(resolveScan(old456, templates, catalog)?.product).toBe(nuts);
    // Both loaded: the inherited code wins, as it did before the migration.
    const twin = { ...nuts, barcode: "210456", name: "NUEZ VIEJA" };
    expect(resolveScan(code, templates, [nuts, twin])?.product).toBe(twin);
  });

  it("prefers a literal catalog match over a scale reading", () => {
    const code = ean13("210232345000");
    const real = { barcode: code, name: "REAL EAN", unitPriceCents: 100 };
    expect(resolveScan(code, [unit], [almendra, real])?.product).toBe(real);
  });

  it("keeps only percentage discounts on scale lines", () => {
    const code = ean13("210232345000");
    const scale = resolveScan(code, [unit], [almendra])!.scale;
    const percent = { ...almendra, discount: { kind: "percent", percent: 10 } as const };
    const promo = { ...almendra, discount: { kind: "nForM", buy: 2, pay: 1 } as const };
    expect(scannedLine(code, percent, scale).discount).toEqual({ kind: "percent", percent: 10 });
    expect(scannedLine(code, promo, scale).discount).toBeUndefined();
  });

  it("rejects a label whose amount is zero", () => {
    const code = ean13("210232000000");
    const scale = resolveScan(code, [unit], [almendra])!.scale;
    expect(() => scannedLine(code, almendra, scale)).toThrow(/importe válido/);
  });
});

describe("isScaleAmountKey", () => {
  it("accepts header + PLU of a layout whose labels carry the amount", () => {
    expect(isScaleAmountKey("200209", [weighed, unit])).toBe(true);
    expect(isScaleAmountKey("210232", [weighed, unit])).toBe(true);
    expect(isScaleAmountKey("20209", [factory])).toBe(false);
    expect(isScaleAmountKey("200209", [factory])).toBe(true);
  });

  it("rejects another header, another length or a non-digit PLU", () => {
    expect(isScaleAmountKey("300209", [weighed, unit])).toBe(false);
    expect(isScaleAmountKey("2002090", [weighed])).toBe(false);
    expect(isScaleAmountKey("20020", [weighed])).toBe(false);
    expect(isScaleAmountKey("20020A", [weighed])).toBe(false);
    expect(isScaleAmountKey("7790001000101", [weighed, unit])).toBe(false);
  });

  it("needs the price per kilo for a layout that only prints the weight", () => {
    expect(isScaleAmountKey("270123", [byWeight])).toBe(false);
  });

  it("needs a price when a weight layout also keys the code, whatever the order", () => {
    const amount: ScaleTemplate = { template: "27PPPPIIIII1", amountDecimals: 0, quantityDecimals: 0 };
    expect(isScaleAmountKey("270123", [amount])).toBe(true);
    expect(isScaleAmountKey("270123", [amount, byWeight])).toBe(false);
    expect(isScaleAmountKey("270123", [byWeight, amount])).toBe(false);
    /* A weight layout under another header leaves these codes alone. */
    expect(isScaleAmountKey("200209", [weighed, byWeight])).toBe(true);
  });

  it("keys a migrated layout by its inherited prefix and its own header, and a headless one by the bare PLU", () => {
    expect(isScaleAmountKey("200209", [widened])).toBe(true);
    expect(isScaleAmountKey("22209", [widened])).toBe(true);
    expect(isScaleAmountKey("220209", [widened])).toBe(false);
    expect(isScaleAmountKey("23209", [{ ...widened, template: "23PPPIIIIIII", formerHeaders: ["22"] }])).toBe(true);
    expect(isScaleAmountKey("22209", [{ ...widened, template: "23PPPIIIIIII", formerHeaders: ["22"] }])).toBe(true);
    const headless: ScaleTemplate = { template: "PPPPIIIIII00", amountDecimals: 0, quantityDecimals: 0 };
    expect(isScaleAmountKey("0209", [headless])).toBe(true);
    expect(isScaleAmountKey("209", [headless])).toBe(false);
  });

  it("needs a price for the new header while old weight labels still read it", () => {
    // A weight layout replaced by an amount one: its labels look up the new
    // header too, and they bring no amount.
    const old: ScaleTemplate = { template: "27PPPPCCCCC0", amountDecimals: 0, quantityDecimals: 3 };
    const amount: ScaleTemplate = { template: "28PPPPIIIIII", amountDecimals: 2, quantityDecimals: 0, catalogPrefix: "27", replaces: old.template };
    expect(isScaleAmountKey("280123", [old, amount])).toBe(false);
    // Once the old layout is gone, only amount labels read it.
    expect(isScaleAmountKey("280123", [amount])).toBe(true);
  });

  it("ignores an invalid layout and answers no without layouts", () => {
    expect(isScaleAmountKey("200209", [{ ...weighed, amountDecimals: 5 }])).toBe(false);
    expect(isScaleAmountKey("200209", [])).toBe(false);
  });
});

describe("labelPrefixes", () => {
  // The store's move from 210PPP00IIII to 240PPPIIIIII.
  const old: ScaleTemplate = { template: "210PPP00IIII", amountDecimals: 0, quantityDecimals: 0 };
  const migrated: ScaleTemplate = { template: "240PPPIIIIII", amountDecimals: 0, quantityDecimals: 0, catalogPrefix: "210", replaces: old.template };

  it("adds the prefixes of the layout replacing it to an old layout's own", () => {
    expect(labelPrefixes(old, [old, migrated])).toEqual(["210", "240"]);
    expect(labelPrefixes(migrated, [old, migrated])).toEqual(["210", "240"]);
  });

  it("keeps a layout's own prefixes when nothing valid with its PLU replaces it", () => {
    expect(labelPrefixes(old, [old])).toEqual(["210"]);
    expect(labelPrefixes(old, [old, { ...migrated, template: "240PPPPIIIII" }])).toEqual(["210"]);
    expect(labelPrefixes(old, [old, { ...migrated, amountDecimals: 5 }])).toEqual(["210"]);
  });
});

describe("scaleTwinCodes", () => {
  it("lists the same PLU under the other prefixes of a migrated layout", () => {
    // The store's move from 210PPP00IIII to 240PPPIIIIII.
    const old: ScaleTemplate = { template: "210PPP00IIII", amountDecimals: 0, quantityDecimals: 0 };
    const migrated: ScaleTemplate = { template: "240PPPIIIIII", amountDecimals: 0, quantityDecimals: 0, catalogPrefix: "210", replaces: old.template };
    expect(scaleTwinCodes("240456", [old, migrated])).toEqual(["210456"]);
    expect(scaleTwinCodes("210456", [old, migrated])).toEqual(["240456"]);
    // Once the old layout is gone, the new one still reads both.
    expect(scaleTwinCodes("210456", [migrated])).toEqual(["240456"]);
  });

  it("lists every header of a chain of migrations", () => {
    const third: ScaleTemplate = { ...widened, template: "23PPPIIIIIII", formerHeaders: ["22"] };
    expect(scaleTwinCodes("22209", [third])).toEqual(["200209", "23209"]);
  });

  it("has nothing for a layout that was never migrated or a code no layout keys", () => {
    expect(scaleTwinCodes("200209", [weighed, unit, factory])).toEqual([]);
    expect(scaleTwinCodes("300209", [widened])).toEqual([]);
    expect(scaleTwinCodes("7790001000101", [widened])).toEqual([]);
    expect(scaleTwinCodes("20020A", [widened])).toEqual([]);
    expect(scaleTwinCodes("200209", [{ ...widened, amountDecimals: 5 }])).toEqual([]);
  });
});

describe("articles without a price", () => {
  const noPrice = { ...almendra, unitPriceCents: 0 };

  it("sell through a label at the label's amount", () => {
    const code = ean13("210232345000");
    const result = resolveScan(code, [unit], [noPrice]);
    expect(scannedLine(code, noPrice, result!.scale).unitPriceCents).toBe(345_000);
  });

  it("refuse the bare code (a scan of it, or a name hit) instead of ringing up $0", () => {
    const result = resolveScan("210232", [unit], [noPrice]);
    expect(result).toEqual({ product: noPrice });
    expect(() => scannedLine("210232", noPrice, undefined)).toThrow(
      /etiqueta de la balanza/,
    );
  });

  it("take a percentage promotion only, the one kind a label keeps", () => {
    expect(keptOnScaleLabel({ kind: "percent", percent: 10 })).toBe(true);
    expect(keptOnScaleLabel({ kind: "nForM", buy: 2, pay: 1 })).toBe(false);
    expect(keptOnScaleLabel({ kind: "price", salePriceCents: 100 })).toBe(false);
    expect(keptOnScaleLabel(undefined)).toBe(false);
  });

  it("list as Balanza instead of a price", () => {
    expect(sellsByScaleLabel(noPrice)).toBe(true);
    expect(sellsByScaleLabel(almendra)).toBe(false);
    expect(catalogPriceText(noPrice)).toBe("Balanza");
    expect(catalogPriceText(honey)).toMatch(/4\.000,00/);
  });
});
