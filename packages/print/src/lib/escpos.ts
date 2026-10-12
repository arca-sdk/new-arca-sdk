const ESC = 0x1b;
const GS = 0x1d;

/**
 * Thermal printers ship with inconsistent code pages, so instead of gambling
 * on one we transliterate to plain ASCII: accents are stripped (á → a, ñ → n)
 * and anything else non-printable becomes "?".
 */
export function normalizeForPrinter(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e\n]/g, "?");
}

/** Builds an ESC/POS byte stream (Epson dialect, the de-facto standard). */
export class EscPosBuilder {
  private bytes: number[] = [];

  raw(...values: number[]): this {
    this.bytes.push(...values);
    return this;
  }

  /** ESC @ — reset the printer to its default state. */
  init(): this {
    return this.raw(ESC, 0x40);
  }

  /** ESC a — 0 left, 1 center, 2 right. */
  align(mode: 0 | 1 | 2): this {
    return this.raw(ESC, 0x61, mode);
  }

  /** ESC E — emphasized mode. */
  bold(on: boolean): this {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }

  /** GS ! — width/height multipliers, 1 to 8 each. */
  size(width: number, height: number): this {
    return this.raw(GS, 0x21, ((width - 1) << 4) | (height - 1));
  }

  text(value: string): this {
    for (const ch of normalizeForPrinter(value)) {
      this.bytes.push(ch === "\n" ? 0x0a : ch.charCodeAt(0));
    }
    return this;
  }

  line(value = ""): this {
    return this.text(value).raw(0x0a);
  }

  /** ESC d — feed n lines. */
  feed(lines: number): this {
    return this.raw(ESC, 0x64, lines);
  }

  /** GS V 66 — feed to the cutting position and partial-cut. */
  cut(): this {
    return this.raw(GS, 0x56, 0x42, 0x00);
  }

  /**
   * GS ( k — QR printed natively by the printer (model 2, error correction M).
   * Supported by Epson TM series and virtually every ESC/POS clone sold as a
   * fiscal/ticket printer. `moduleSize` is the dot width of each QR module.
   */
  qr(data: string, moduleSize = 5): this {
    const payload = Array.from(data, (ch) => ch.charCodeAt(0) & 0x7f);
    const storeLen = payload.length + 3;
    return this.raw(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00)
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, moduleSize)
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31)
      .raw(GS, 0x28, 0x6b, storeLen & 0xff, (storeLen >> 8) & 0xff, 0x31, 0x50, 0x30, ...payload)
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);
  }

  /**
   * GS k — a CODE128 barcode of `digits` in code set C (two digits per
   * symbol, the densest for a number), printed natively with the digits
   * under it. The command predates the QR's GS ( k, so a printer that
   * prints the ARCA QR prints this too. `digits` must be an even count.
   */
  code128(digits: string, height = 60, moduleWidth = 2): this {
    const pairs = digits.match(/\d\d/g);
    if (!pairs || pairs.join("") !== digits) {
      throw new Error("CODE128 set C takes an even number of digits");
    }
    return this.raw(GS, 0x68, height) // GS h: bar height in dots
      .raw(GS, 0x77, moduleWidth) // GS w: narrowest bar in dots
      .raw(GS, 0x48, 2) // GS H: the digits below the bars
      .raw(GS, 0x66, 0) // GS f: in font A
      .raw(GS, 0x6b, 73, pairs.length + 2, 0x7b, 0x43, ...pairs.map(Number));
  }

  build(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}
