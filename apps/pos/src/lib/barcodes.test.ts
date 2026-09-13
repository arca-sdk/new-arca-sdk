import { describe, expect, it } from "vitest";
import {
  gs1CheckDigit,
  lookupCandidates,
  parseScaleBarcode,
  resolveScan,
  scannedLine,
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
  });
});

describe("parseScaleBarcode", () => {
  it("reads header, PLU and whole-peso amount from the store's layout", () => {
    // PLU 232, $3.450, fixed 00, then the check digit.
    const scan = parseScaleBarcode(ean13("210232345000"), [weighed, unit]);
    expect(scan).toMatchObject({ template: unit, catalogBarcode: "210232", amountCents: 345_000 });
    expect(scan?.quantity).toBeUndefined();
  });

  it("reads the factory layout with two decimals", () => {
    const scan = parseScaleBarcode(ean13("200261001363"), [factory]);
    expect(scan).toMatchObject({ catalogBarcode: "200261", amountCents: 1363 });
  });

  it("reads a quantity field in grams", () => {
    const scan = parseScaleBarcode(ean13("27012300250" + "0"), [byWeight]);
    expect(scan).toMatchObject({ catalogBarcode: "270123", quantity: 0.25 });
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
    expect(parseScaleBarcode(ean13("210232345000"), [broken, unit])?.catalogBarcode).toBe("210232");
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
