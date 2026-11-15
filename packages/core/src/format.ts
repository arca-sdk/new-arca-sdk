/**
 * Display and input helpers shared by every app UI and server function: ARS
 * money, the voucher/date strings ARCA uses, and Buenos Aires calendar dates.
 *
 * Browser-safe and Convex-safe by design: this module backs the
 * `@arca-sdk/core/format` subpath export, must never import Node-only
 * modules, and builds its Intl formatters lazily so merely importing it does
 * no work in restricted runtimes.
 */

const BUENOS_AIRES = "America/Argentina/Buenos_Aires";

let arsFormatter: Intl.NumberFormat | undefined;

function ars(): Intl.NumberFormat {
  arsFormatter ??= new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
  });
  return arsFormatter;
}

/** Formats pesos with es-AR conventions: 1234.5 → "$ 1.234,50". */
export function formatArs(pesos: number): string {
  return ars().format(pesos);
}

/** Formats integer ARS cents with es-AR conventions: 123450 → "$ 1.234,50". */
export function formatCents(cents: number): string {
  return ars().format(cents / 100);
}

let wholeArsFormatter: Intl.NumberFormat | undefined;

/** The ARS formatter with no decimals, built lazily like `ars()`. */
function wholeArs(): Intl.NumberFormat {
  wholeArsFormatter ??= new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  return wholeArsFormatter;
}

/**
 * formatCents without the ",00" when the amount is whole pesos: 123400 →
 * "$ 1.234", 123450 → "$ 1.234,50". For prices set in whole pesos (shelf
 * labels), where the decimals are noise; a price with cents keeps them
 * rather than being rounded.
 */
export function formatCentsShort(cents: number): string {
  return cents % 100 === 0 ? wholeArs().format(cents / 100) : formatCents(cents);
}

/* -------------------------------------------------------------------------
 * Net content: the weight, volume or count a pack holds ("500 g", "1,5 kg",
 * "900 ml", "2,25 L", "12 u"), stored normalized to a base unit so shelf
 * labels can print a price per kilo, litre or unit.
 * ------------------------------------------------------------------------- */

/** Base units a net content is stored in: grams, millilitres or units. */
export type NetContentUnit = "g" | "ml" | "u";

/** A pack's net content in whole base units: 1,5 kg → { 1500, "g" }. */
export interface NetContent {
  quantity: number;
  unit: NetContentUnit;
}

export const NET_CONTENT_UNITS: readonly NetContentUnit[] = ["g", "ml", "u"];

/** Whether `content` is a whole positive quantity of a known base unit. */
export function isValidNetContent(content: NetContent): boolean {
  return (
    NET_CONTENT_UNITS.includes(content.unit) &&
    Number.isInteger(content.quantity) &&
    content.quantity > 0
  );
}

/**
 * How a unit is written on packs and in the previous system's names, and
 * what it scales to. Longer spellings go first inside each group so the
 * regex prefers "kgs" over "kg" and "grs" over "g".
 */
const UNIT_ALIASES: { spellings: string; unit: NetContentUnit; factor: number }[] = [
  { spellings: "kilogramos|kilogramo|kilos|kilo|kgs|kg", unit: "g", factor: 1000 },
  { spellings: "gramos|gramo|grs|gr|g", unit: "g", factor: 1 },
  { spellings: "litros|litro|lts|lt|l", unit: "ml", factor: 1000 },
  {
    spellings: "mililitros|mililitro|mls|ml|cm3|cm³|cc",
    unit: "ml",
    factor: 1,
  },
  { spellings: "unidades|unidad|unid|uni|un|u", unit: "u", factor: 1 },
];

const UNIT_PATTERN = UNIT_ALIASES.map((alias) => `(?:${alias.spellings})`).join("|");

/** Digits with an optional decimal part, comma or dot: "500", "1,5", "2.25". */
const QUANTITY_PATTERN = String.raw`\d+(?:[.,]\d+)?`;

/**
 * Packs in a multipack: a whole number from 1 up, so a grade like the "000"
 * in "Harina 000 x 1 kilo" is not read as zero packs.
 */
const PACKS_PATTERN = String.raw`[1-9]\d*`;

/**
 * A whole field of net content: the quantity, optional space, the unit and
 * nothing else ("500g", "1,5 kg", "900 mL", "12 u").
 */
const NET_CONTENT_INPUT = new RegExp(
  String.raw`^(${QUANTITY_PATTERN})\s*(${UNIT_PATTERN})$`,
  "iu",
);

/**
 * A quantity and unit inside a product name. The number must not continue a
 * word, a code or another number (so "x12" or "A1500g" do not read as
 * 12 u / 1500 g), the unit must end there ("500 gramos" but not "500 grande"
 * or "1 litros-de-más"), and a "6x" or "x6" multiplier around it makes a
 * multipack ("6x473ml" → 2838 ml, "125g x 4" → 500 g).
 */
const NET_CONTENT_IN_NAME = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,])(?:(${PACKS_PATTERN})\s*[x×]\s*)?(${QUANTITY_PATTERN})\s*(${UNIT_PATTERN})(?![\p{L}\p{N}])(?:\s*[x×]\s*(${PACKS_PATTERN})(?![\p{N}.,]))?`,
  "giu",
);

/**
 * "x kg", "por kilo", "x litro": sold by the reference unit with no number
 * in front, which is one kilo or one litre.
 */
const PER_UNIT_IN_NAME = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:x|×|por)\s*(kilogramo|kilo|kg|litro|lt|l)(?![\p{L}\p{N}])`,
  "iu",
);

/** "x12", "x 30" with nothing unit-like behind: a count of units. */
const COUNT_IN_NAME = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[x×]\s*(\d+)(?![\p{L}\p{N}.,])`,
  "iu",
);

/** The base unit and scale behind a spelling the patterns matched ("kg" → g × 1000). */
function unitOf(spelling: string): { unit: NetContentUnit; factor: number } {
  const lower = spelling.toLowerCase();
  for (const alias of UNIT_ALIASES) {
    if (alias.spellings.split("|").includes(lower)) return alias;
  }
  throw new Error(`Unidad desconocida: ${spelling}`);
}

/**
 * Scales a typed quantity to whole base units, or `undefined` when the
 * result is not a whole positive number: "1,5" kg → 1500 g, "0,5" g → none.
 */
function toBaseUnits(quantity: string, spelling: string): NetContent | undefined {
  const { unit, factor } = unitOf(spelling);
  const value = Number(quantity.replace(",", "."));
  const scaled = Math.round(value * factor);
  // "2,275" kg is 2275 g up to float noise; "0,5" g or "1,5" u is no whole
  // amount of the base unit.
  if (Math.abs(scaled - value * factor) > 1e-6) return undefined;
  return scaled > 0 ? { quantity: scaled, unit } : undefined;
}

/**
 * Parses a net-content field ("500g", "1,5 kg", "900 mL", "2.25 L", "12 u",
 * "cc" or "cm3" for millilitres) into whole base units, or `undefined` when
 * it is empty, misspelt or not whole ("0,5 g").
 */
export function parseNetContent(input: string): NetContent | undefined {
  const match = NET_CONTENT_INPUT.exec(input.trim());
  if (!match) return undefined;
  // Both groups are mandatory in the pattern, so a match always has them.
  return toBaseUnits(match[1]!, match[2]!);
}

/**
 * Finds the net content written in a product name, the way packs and the
 * previous system spell it: "Yerba mate 1kg", "Aceite 900 ml", "Gaseosa
 * 2.25L", "Cerveza 6x473ml" (a multipack adds up), "Queso cremoso x kg"
 * (one kilo) or "Huevos x12" (twelve units). A weight or volume wins over a
 * count when the name has both ("Alfajores 6 u 300 g" → 300 g); the first
 * one in the name wins otherwise. `undefined` when the name says nothing
 * usable.
 */
export function detectNetContent(name: string): NetContent | undefined {
  let count: NetContent | undefined;
  for (const match of name.matchAll(NET_CONTENT_IN_NAME)) {
    const content = toBaseUnits(match[2]!, match[3]!);
    if (!content) continue;
    const packs = Number(match[1] ?? match[4] ?? 1);
    const total = { ...content, quantity: content.quantity * packs };
    if (content.unit !== "u") return total;
    count ??= total;
  }
  if (count) return count;
  const perUnit = PER_UNIT_IN_NAME.exec(name);
  if (perUnit) return toBaseUnits("1", perUnit[1]!);
  const bare = COUNT_IN_NAME.exec(name);
  if (bare) return toBaseUnits(bare[1]!, "u");
  return undefined;
}

let netContentFormatter: Intl.NumberFormat | undefined;

/** "1,25 kg", "2,25 L": a kilo or litre amount with es-AR decimals. */
function bigUnit(value: number, symbol: string): string {
  netContentFormatter ??= new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 3,
  });
  return `${netContentFormatter.format(value)} ${symbol}`;
}

/**
 * Formats a net content for labels, lists and the edit field: base units
 * below a thousand, kilos or litres with up to three decimals from there on
 * — 500 g → "500 g", 1250 g → "1,25 kg", 900 ml → "900 ml", 2250 ml →
 * "2,25 L", 12 u → "12 u". parseNetContent reads every output back.
 */
export function formatNetContent({ quantity, unit }: NetContent): string {
  switch (unit) {
    case "g":
      return quantity < 1000 ? `${quantity} g` : bigUnit(quantity / 1000, "kg");
    case "ml":
      return quantity < 1000 ? `${quantity} ml` : bigUnit(quantity / 1000, "L");
    case "u":
      return `${quantity} u`;
  }
}

/**
 * The unit a shelf label compares prices by: "kg" for a weight, "L" for a
 * volume, "u" for a count — the "/kg" in "$ 100,00/kg".
 */
export function referenceUnitLabel(unit: NetContentUnit): string {
  switch (unit) {
    case "g":
      return "kg";
    case "ml":
      return "L";
    case "u":
      return "u";
  }
}

/**
 * The largest amount the apps accept, in integer cents: $9.999.999.999,99.
 * Server validators and price inputs share it so the form never enables a
 * submit the server is going to refuse.
 */
export const MAX_AMOUNT_CENTS = 999_999_999_999;

/**
 * With a decimal comma, the integer part is either plain digits or properly
 * formed three-digit dot groups ("1.234.567,89"); anything else ("12.34,56",
 * "1..234,56") is a typo that must not be read as a different valid price.
 */
const GROUPED_ARS_PATTERN = /^(?:\d+|\d{1,3}(?:\.\d{3})+)?,\d{0,2}$/;

/**
 * Parses a user-typed price into integer cents, or `undefined` when it is not
 * a positive amount with at most two decimals. With a comma the dots are
 * es-AR thousands separators ("1.234,56") and must form valid groups; without
 * one a dot is the decimal point ("1234.56"). A dot-only "1.234" is ambiguous
 * and rejected rather than guessed.
 */
export function parsePriceToCents(input: string): number | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return undefined;
  if (trimmed.includes(",") && !GROUPED_ARS_PATTERN.test(trimmed)) {
    return undefined;
  }
  const normalized = trimmed.includes(",")
    ? trimmed.replaceAll(".", "").replace(",", ".")
    : trimmed;
  if (!/^\d*(?:\.\d{0,2})?$/.test(normalized)) return undefined;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value * 100);
}

/** The edit-field text for a stored price: 185050 → "1850,50". */
export function centsToPriceInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** Formats a CUIT as "20-12345678-9", the way it is printed on tickets. */
export function formatCuit(cuit: number): string {
  const digits = String(cuit).padStart(11, "0");
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
}

/** Formats a voucher as "0001-00000042". */
export function formatVoucher(pointOfSale: number, voucherNumber: number): string {
  return `${String(pointOfSale).padStart(4, "0")}-${String(voucherNumber).padStart(8, "0")}`;
}

/** Formats a yyyymmdd string as dd/mm/yyyy; anything else comes back as is. */
export function formatYyyymmdd(value: string): string {
  if (!/^\d{8}$/.test(value)) return value;
  return `${value.slice(6, 8)}/${value.slice(4, 6)}/${value.slice(0, 4)}`;
}

let isoDateFormatter: Intl.DateTimeFormat | undefined;

/** "2026-08-15" (RFC 3339 full-date) in the Buenos Aires timezone. */
export function isoDateInBuenosAires(timestamp: number): string {
  isoDateFormatter ??= new Intl.DateTimeFormat("en-CA", {
    timeZone: BUENOS_AIRES,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return isoDateFormatter.format(new Date(timestamp));
}

/** "20260815" in Buenos Aires — the CbteFch / FchServ* format WSFE expects. */
export function yyyymmddInBuenosAires(timestamp: number): string {
  return isoDateInBuenosAires(timestamp).replaceAll("-", "");
}

/** Today as yyyymmdd in Buenos Aires, for the CbteFch of a voucher emitted now. */
export function todayInBuenosAires(): string {
  return yyyymmddInBuenosAires(Date.now());
}

let timestampFormatter: Intl.DateTimeFormat | undefined;
let timeFormatter: Intl.DateTimeFormat | undefined;

/** "10:20" — the time of day (viewer's timezone), for lists of one day. */
export function formatTime(timestamp: number): string {
  timeFormatter ??= new Intl.DateTimeFormat("es-AR", { timeStyle: "short" });
  return timeFormatter.format(new Date(timestamp));
}

/** "15/8/26 10:20" — short es-AR date and time (viewer's timezone) for list rows. */
export function formatTimestamp(timestamp: number): string {
  timestampFormatter ??= new Intl.DateTimeFormat("es-AR", {
    dateStyle: "short",
    timeStyle: "short",
  });
  return timestampFormatter.format(new Date(timestamp));
}

/* -------------------------------------------------------------------------
 * Calendar days. A register's day is its own local day (the browser's
 * timezone), the same clock the ticket timestamps are shown in, so "today"
 * matches what the cashier sees on the tickets. Days travel as `YYYY-MM-DD`
 * strings, which sort chronologically as plain strings.
 * ------------------------------------------------------------------------- */

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `value` is a `YYYY-MM-DD` date that exists (no 2026-02-30). */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/** `YYYY-MM-DD` of a timestamp in the local timezone. */
export function toIsoDate(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local timestamp range `[from, to)` covering one calendar day. */
export function localDayRange(isoDate: string): { from: number; to: number } {
  const [year, month, day] = isoDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const from = new Date(year, month - 1, day).getTime();
  // Built from the date parts rather than from + 24h, so a DST change
  // inside the day still ends at the next local midnight.
  const to = new Date(year, month - 1, day + 1).getTime();
  return { from, to };
}

/** The `YYYY-MM-DD` `days` after (or, negative, before) `isoDate`. */
export function shiftIsoDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return toIsoDate(new Date(year, month - 1, day + days).getTime());
}

/**
 * The offset the browser reports for its timezone, in minutes to ADD to UTC
 * to get local time (Buenos Aires → -180). The sign is the opposite of
 * `Date.prototype.getTimezoneOffset`, which is what this wraps, so the
 * value reads like the "-03:00" in an ISO timestamp.
 */
export function localUtcOffsetMinutes(now = new Date()): number {
  return -now.getTimezoneOffset();
}

/** The widest offset any timezone uses (UTC+14 / UTC-12), in minutes. */
export const MAX_UTC_OFFSET_MINUTES = 14 * 60;

/** Whether `offset` is a whole number of minutes some timezone could report. */
export function isValidUtcOffset(offset: number): boolean {
  return (
    Number.isInteger(offset) &&
    offset >= -MAX_UTC_OFFSET_MINUTES &&
    offset <= MAX_UTC_OFFSET_MINUTES
  );
}

/**
 * The `YYYY-MM-DD` a timestamp falls on in the timezone `utcOffsetMinutes`
 * describes (see localUtcOffsetMinutes), computed without the runtime's
 * own timezone: a server or a Convex function can key a ticket by the
 * register's day, not by UTC.
 */
export function isoDateAtOffset(timestamp: number, utcOffsetMinutes: number): string {
  return new Date(timestamp + utcOffsetMinutes * 60_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * The timestamps `[from, to)` of the `YYYY-MM-DD` day in the timezone
 * `utcOffsetMinutes` describes: the inverse of isoDateAtOffset, for a
 * server that looks up a register day's tickets.
 */
export function dayRangeAtOffset(
  isoDate: string,
  utcOffsetMinutes: number,
): { from: number; to: number } {
  const [year, month, day] = isoDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const from = Date.UTC(year, month - 1, day) - utcOffsetMinutes * 60_000;
  return { from, to: from + 86_400_000 };
}

/** The hour of day (0–23) of a timestamp in the timezone `utcOffsetMinutes` describes. */
export function hourAtOffset(timestamp: number, utcOffsetMinutes: number): number {
  return new Date(timestamp + utcOffsetMinutes * 60_000).getUTCHours();
}

/** "2026-09" — the calendar month a `YYYY-MM-DD` day belongs to. */
export function monthOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

/** The first and last `YYYY-MM-DD` of a `YYYY-MM` month. */
export function monthDayRange(month: string): { first: string; last: string } {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  // Day 0 of the next month is this month's last day.
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return {
    first: `${month}-01`,
    last: `${month}-${String(lastDay).padStart(2, "0")}`,
  };
}

/** The UTC midnight of a `YYYY-MM-DD` day, as a timestamp. */
function utcMidnight(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return Date.UTC(year, month - 1, day);
}

/** Every `YYYY-MM-DD` from `fromDay` to `toDay`, both included, in order. */
export function isoDatesBetween(fromDay: string, toDay: string): string[] {
  const days: string[] = [];
  // Walk in UTC so the loop never depends on the runtime's timezone.
  let cursor = utcMidnight(fromDay);
  const end = utcMidnight(toDay);
  while (cursor <= end) {
    days.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 86_400_000;
  }
  return days;
}

/** Monday = 0 … Sunday = 6 of a `YYYY-MM-DD` day, independent of the runtime's timezone. */
export function weekdayOf(isoDate: string): number {
  // getUTCDay is Sunday = 0; shift so the week starts on Monday.
  return (new Date(utcMidnight(isoDate)).getUTCDay() + 6) % 7;
}

let dayFormatter: Intl.DateTimeFormat | undefined;
let monthFormatter: Intl.DateTimeFormat | undefined;
let shortMonthFormatter: Intl.DateTimeFormat | undefined;

/** "13/09/2026" for a `YYYY-MM-DD` day, independent of the viewer's timezone. */
export function formatIsoDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}/${month}/${year}`;
}

/** "13 sep" for a `YYYY-MM-DD` day, for chart axes and short lists. */
export function formatIsoDateShort(isoDate: string): string {
  dayFormatter ??= new Intl.DateTimeFormat("es-AR", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  });
  return dayFormatter.format(new Date(`${isoDate}T00:00:00Z`));
}

/** "septiembre 2026" for a `YYYY-MM` month. */
export function formatMonth(month: string): string {
  monthFormatter ??= new Intl.DateTimeFormat("es-AR", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  });
  return monthFormatter.format(new Date(`${month}-01T00:00:00Z`));
}

/** "sep 2026" for a `YYYY-MM` month, for chart axes. */
export function formatMonthShort(month: string): string {
  shortMonthFormatter ??= new Intl.DateTimeFormat("es-AR", {
    timeZone: "UTC",
    month: "short",
    year: "numeric",
  });
  return shortMonthFormatter.format(new Date(`${month}-01T00:00:00Z`));
}
