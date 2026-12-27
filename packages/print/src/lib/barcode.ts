/**
 * Minimal EAN-13 and Code 128 encoders. Both return the symbol as a string
 * of "1" (bar) and "0" (space) modules; the UI scales one module to a fixed
 * width in millimetres. Self-contained on purpose — this replaced the
 * jsbarcode dependency, which was only used for these two symbologies.
 */

/** 13 digits whose last digit matches the EAN-13 check digit. */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = code.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === code.charCodeAt(12) - 48;
}

/**
 * Real EAN-13 codes print in their native symbology so store scanners read
 * them as-is; anything else (internal codes, alphanumerics) falls back to
 * Code 128, which encodes any printable ASCII string.
 */
export function barcodeFormat(code: string): "EAN13" | "CODE128" {
  return isValidEan13(code) ? "EAN13" : "CODE128";
}

/* -------------------------------------------------------------------------
 * EAN-13 (ISO/IEC 15420): 95 modules — guard 101, six left digits (7 modules
 * each, L or G pattern chosen by the first digit's parity key), guard 01010,
 * six right digits (R pattern), guard 101.
 * ------------------------------------------------------------------------- */

const EAN_L = [
  "0001101",
  "0011001",
  "0010011",
  "0111101",
  "0100011",
  "0110001",
  "0101111",
  "0111011",
  "0110111",
  "0001011",
];

/** Left-half parity per first digit: L = odd (L-code), G = even (G-code). */
const EAN_PARITY = [
  "LLLLLL",
  "LLGLGG",
  "LLGGLG",
  "LLGGGL",
  "LGLLGG",
  "LGGLLG",
  "LGGGLL",
  "LGLGLG",
  "LGLGGL",
  "LGGLGL",
];

function complement(pattern: string): string {
  return [...pattern].map((bit) => (bit === "1" ? "0" : "1")).join("");
}

function reverse(pattern: string): string {
  return [...pattern].reverse().join("");
}

export function ean13Modules(code: string): string | null {
  if (!isValidEan13(code)) return null;
  const digits = [...code].map(Number);
  const parity = EAN_PARITY[digits[0]];
  let out = "101";
  for (let i = 1; i <= 6; i++) {
    const l = EAN_L[digits[i]];
    // R is the complement of L; G is R reversed.
    out += parity[i - 1] === "L" ? l : reverse(complement(l));
  }
  out += "01010";
  for (let i = 7; i <= 12; i++) {
    out += complement(EAN_L[digits[i]]);
  }
  return out + "101";
}

/* -------------------------------------------------------------------------
 * Code 128 (ISO/IEC 15417): each symbol value 0–106 is 11 modules given as
 * alternating bar/space widths (the stop symbol has a 2-module ending bar,
 * 13 in total). Encoded with code sets B (printable ASCII) and C (digit
 * pairs), switching to C for runs of 4+ digits or an all-digit tail.
 * ------------------------------------------------------------------------- */

// prettier-ignore
const CODE128_WIDTHS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213",
  "122312", "132212", "221213", "221312", "231212", "112232", "122132",
  "122231", "113222", "123122", "123221", "223211", "221132", "221231",
  "213212", "223112", "312131", "311222", "321122", "321221", "312212",
  "322112", "322211", "212123", "212321", "232121", "111323", "131123",
  "131321", "112313", "132113", "132311", "211313", "231113", "231311",
  "112133", "112331", "132131", "113123", "113321", "133121", "313121",
  "211331", "231131", "213113", "213311", "213131", "311123", "311321",
  "331121", "312113", "312311", "332111", "314111", "221411", "431111",
  "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114",
  "413111", "241112", "134111", "111242", "121142", "121241", "114212",
  "124112", "124211", "411212", "421112", "421211", "212141", "214121",
  "412121", "111143", "111341", "131141", "114113", "114311", "411113",
  "411311", "113141", "114131", "311141", "411131", "211412", "211214",
  "211232", "2331112",
];

const START_B = 104;
const START_C = 105;
const SWITCH_TO_C = 99;
const SWITCH_TO_B = 100;
const STOP = 106;

/** Length of the run of consecutive digits starting at `from`. */
function digitRun(text: string, from: number): number {
  let length = 0;
  while (/\d/.test(text[from + length] ?? "")) length++;
  return length;
}

export function code128Modules(text: string): string | null {
  if (text.length === 0 || !/^[\x20-\x7e]+$/.test(text)) return null;

  const values: number[] = [];
  let set: "B" | "C" | undefined;
  let i = 0;
  while (i < text.length) {
    const run = digitRun(text, i);
    const pairs = run - (run % 2);
    if (pairs >= 4 || (pairs >= 2 && run === text.length - i)) {
      if (set !== "C") values.push(set === undefined ? START_C : SWITCH_TO_C);
      set = "C";
      for (const end = i + pairs; i < end; i += 2) {
        values.push(Number(text.slice(i, i + 2)));
      }
    } else {
      if (set !== "B") values.push(set === undefined ? START_B : SWITCH_TO_B);
      set = "B";
      values.push(text.charCodeAt(i) - 32);
      i++;
    }
  }

  let sum = values[0];
  for (let j = 1; j < values.length; j++) sum += values[j] * j;
  values.push(sum % 103, STOP);

  let out = "";
  for (const value of values) {
    const widths = CODE128_WIDTHS[value];
    for (let j = 0; j < widths.length; j++) {
      out += (j % 2 === 0 ? "1" : "0").repeat(widths.charCodeAt(j) - 48);
    }
  }
  return out;
}

/**
 * Light margin each symbology needs on both sides, in modules, so a scanner
 * can tell where the symbol starts and ends: EAN-13 asks for 11 on the left
 * and 7 on the right (ISO/IEC 15420), Code 128 for 10 on each side
 * (ISO/IEC 15417). Rendered as part of the symbol so the white space
 * survives whatever surrounds it — tight cells, cut guides, neighbours.
 */
export function quietZoneModules(format: "EAN13" | "CODE128"): {
  left: number;
  right: number;
} {
  return format === "EAN13" ? { left: 11, right: 7 } : { left: 10, right: 10 };
}

/** The product code as printable modules, or null if it can't be encoded. */
export function barcodeModules(value: string): string | null {
  return barcodeFormat(value) === "EAN13"
    ? ean13Modules(value)
    : code128Modules(value);
}
