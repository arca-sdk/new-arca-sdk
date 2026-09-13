/**
 * Minimal reader for dBASE / Visual FoxPro `.DBF` tables, enough to import
 * the catalog of a legacy point-of-sale system in the browser. It only
 * covers the fixed-width record area: memo (`.FPT`) and index (`.CDX`)
 * companions are ignored, so memo fields come back as their block pointer.
 */

export type DbfValue = string | number | boolean | Date | null;

export interface DbfField {
  name: string;
  /** dBASE type letter: C, N, F, I, B, L, D, T, Y, M, G, … */
  type: string;
  length: number;
  decimals: number;
}

export interface DbfRecord {
  /** Soft-deleted rows stay in the file with a `*` marker until a PACK. */
  deleted: boolean;
  values: Record<string, DbfValue>;
}

export interface DbfTable {
  fields: DbfField[];
  records: DbfRecord[];
}

export interface DbfOptions {
  /**
   * Decodes the raw bytes of a character field (already right-trimmed of
   * padding). Defaults to Windows-1252, the usual code page of Latin
   * American dBASE data.
   */
  decodeText?: (bytes: Uint8Array) => string;
}

const HEADER_TERMINATOR = 0x0d;
const FIELD_DESCRIPTOR_SIZE = 32;
/** Visual FoxPro marks `_NullFlags` and friends as system columns. */
const SYSTEM_COLUMN_FLAG = 0x01;

const cp1252 = new TextDecoder("windows-1252");
const ascii = new TextDecoder("ascii");

export function readDbf(buffer: ArrayBuffer, options: DbfOptions = {}): DbfTable {
  const decodeText = options.decodeText ?? ((bytes) => cp1252.decode(bytes));
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (buffer.byteLength < 32) {
    throw new Error("El archivo es demasiado corto para ser una tabla DBF.");
  }

  const recordCount = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);

  const fields: (DbfField & { offset: number; system: boolean })[] = [];
  let offset = 1; // byte 0 of every record is the deletion marker
  for (
    let pos = 32;
    pos + FIELD_DESCRIPTOR_SIZE <= headerLength && bytes[pos] !== HEADER_TERMINATOR;
    pos += FIELD_DESCRIPTOR_SIZE
  ) {
    const nameBytes = bytes.subarray(pos, pos + 11);
    const nul = nameBytes.indexOf(0);
    const name = ascii.decode(nul === -1 ? nameBytes : nameBytes.subarray(0, nul));
    const length = bytes[pos + 16]!;
    fields.push({
      name,
      type: String.fromCharCode(bytes[pos + 11]!),
      length,
      decimals: bytes[pos + 17]!,
      offset,
      system: (bytes[pos + 18]! & SYSTEM_COLUMN_FLAG) !== 0,
    });
    offset += length;
  }
  if (fields.length === 0 || offset !== recordLength) {
    throw new Error("La cabecera DBF no coincide con el largo de registro.");
  }

  const records: DbfRecord[] = [];
  for (let i = 0; i < recordCount; i++) {
    const start = headerLength + i * recordLength;
    if (start + recordLength > buffer.byteLength) {
      // Returning the rows read so far would let an import report success
      // on a partial catalog.
      throw new Error(
        `El archivo DBF está truncado: declara ${recordCount} registros pero termina en el ${i}.`,
      );
    }
    const values: Record<string, DbfValue> = {};
    for (const field of fields) {
      if (field.system) continue;
      const at = start + field.offset;
      values[field.name] = readValue(field, bytes.subarray(at, at + field.length), view, at, decodeText);
    }
    records.push({ deleted: bytes[start] === 0x2a, values });
  }

  return {
    fields: fields.filter((f) => !f.system).map(({ name, type, length, decimals }) => ({ name, type, length, decimals })),
    records,
  };
}

function readValue(
  field: DbfField,
  raw: Uint8Array,
  view: DataView,
  at: number,
  decodeText: (bytes: Uint8Array) => string,
): DbfValue {
  switch (field.type) {
    case "C":
      return decodeText(trimPadding(raw));
    case "N":
    case "F": {
      const text = ascii.decode(raw).trim();
      if (text === "") return null;
      const value = Number(text);
      return Number.isNaN(value) ? null : value;
    }
    case "I":
      return view.getInt32(at, true);
    case "B":
      return view.getFloat64(at, true);
    case "Y":
      return Number(view.getBigInt64(at, true)) / 10_000;
    case "L": {
      const char = String.fromCharCode(raw[0] ?? 0x20);
      if ("TtYy".includes(char)) return true;
      if ("FfNn".includes(char)) return false;
      return null;
    }
    case "D": {
      const text = ascii.decode(raw).trim();
      return /^\d{8}$/.test(text) ? text : null;
    }
    case "T": {
      const julianDay = view.getInt32(at, true);
      const millis = view.getInt32(at + 4, true);
      if (julianDay === 0) return null;
      // Julian day 2440588 is 1970-01-01.
      return new Date((julianDay - 2_440_588) * 86_400_000 + millis);
    }
    case "M":
    case "G":
      // Block pointer into the .FPT file; the memo text itself is not read.
      return raw.length === 4 ? view.getInt32(at, true) : Number(ascii.decode(raw).trim()) || null;
    default:
      return decodeText(trimPadding(raw));
  }
}

/** Character fields are padded with spaces (or NULs) to their fixed width. */
function trimPadding(raw: Uint8Array): Uint8Array {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === 0x20 || raw[end - 1] === 0x00)) end--;
  return raw.subarray(0, end);
}
