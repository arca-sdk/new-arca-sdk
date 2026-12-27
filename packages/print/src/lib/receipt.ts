import {
  formatCuit,
  formatIsoDate,
  formatVoucher,
  formatYyyymmdd,
  isoDateInBuenosAires,
} from "@arca-sdk/core/format";
import {
  DOC_TIPO_OTRO,
  invoiceClassLabel,
  receptorDocLabel,
  type ProductDiscount,
} from "@arca-sdk/core/invoice";
import { EscPosBuilder, type TicketLine } from "./escpos";

// Re-exported for callers that reached these through the print package.
export { formatVoucher, formatYyyymmdd, isoDateInBuenosAires };

/** One ticket line (amounts in pesos). */
export interface PrintableItem {
  description: string;
  quantity: number;
  /**
   * The line's amount: before its own `discount` when it has one, and before
   * the ticket's `globalDiscount` when the ticket has one; otherwise what
   * the line charged.
   */
  totalAmount: number;
  /** The line's own discount (its promotion) and what it took off, printed under it. */
  discount?: { rule: ProductDiscount; amount: number };
  /**
   * The ticket's `globalDiscount` did not reach this line, or not all of it
   * (a promotion that does not stack leaves it only the units it did not
   * group): it is marked "(*)".
   */
  withoutGlobalDiscount?: boolean;
}

/**
 * A whole-ticket percentage discount (amounts in pesos), printed with the
 * subtotal it comes off of. When some line did not take it, it also prints
 * the amount it is a percentage of, so the customer can check it.
 */
export interface PrintableGlobalDiscount {
  percent: number;
  /** The lines it reached, after their own discounts. */
  base: number;
  amount: number;
}

/** Everything the thermal ticket needs about one approved invoice. */
export interface PrintableInvoice {
  createdAt: number;
  environment: "production" | "homologacion";
  cuit: number;
  pointOfSale: number;
  voucherType: number;
  voucherNumber: number;
  amount: number;
  currency: string;
  cae: string;
  /** yyyymmdd */
  caeExpiration?: string;
  docTipo: number;
  docNro: number;
  /** CondicionIVAReceptorId as sent to WSFE; defaults to 5 (Consumidor Final). */
  receptorCondicionIVAId?: number;
  /**
   * Net (IVA excluded) in pesos; printed with ivaAmount before the TOTAL on
   * every class, Factura C included. Absent on rows recorded before the
   * breakdown was stored, which print the total alone.
   */
  netAmount?: number;
  /** IVA contained in the total, in pesos; printed with netAmount. */
  ivaAmount?: number;
  /** Ticket lines; when present they print above the totals. */
  items?: PrintableItem[];
  globalDiscount?: PrintableGlobalDiscount;
  /**
   * Notas de crédito: the annulled voucher, printed as a reference line
   * ("Asociado: Factura B 0002-00000005") under the receiver block.
   */
  asociado?: { label: string; voucher: string };
  /**
   * Notas de crédito without a voucher to credit (a return without its
   * sale): the period of sales they adjust, as `YYYY-MM-DD` days, printed
   * where the reference to the factura goes.
   */
  periodoAsociado?: { from: string; to: string };
  /** The code a register scans to find this ticket again (see lookupCodeLines). */
  lookupCode?: string;
}

/**
 * An invoice row as the apps store it in Convex, as far as its ticket
 * goes. Rows recorded before receiver support have no receptor fields and
 * print as sin identificar.
 */
export interface StoredInvoice {
  createdAt: number;
  environment: "production" | "homologacion";
  cuit: number;
  pointOfSale: number;
  voucherType: number;
  voucherNumber: number;
  amount: number;
  currency: string;
  status: "approved" | "rejected";
  cae?: string;
  caeExpiration?: string;
  receptorDocTipo?: number;
  receptorDocNro?: number;
  receptorCondicionIVAId?: number;
  netAmount?: number;
  ivaAmount?: number;
}

/**
 * The ticket of a stored invoice, for a reprint; undefined when there is
 * nothing to print (a rejected attempt, which has no CAE). The caller adds
 * what only it stores: the ticket lines, the "Asociado" reference.
 */
export function storedInvoicePrintable(
  row: StoredInvoice,
): PrintableInvoice | undefined {
  if (row.status !== "approved" || !row.cae) return undefined;
  return {
    createdAt: row.createdAt,
    environment: row.environment,
    cuit: row.cuit,
    pointOfSale: row.pointOfSale,
    voucherType: row.voucherType,
    voucherNumber: row.voucherNumber,
    amount: row.amount,
    currency: row.currency,
    cae: row.cae,
    caeExpiration: row.caeExpiration,
    docTipo: row.receptorDocTipo ?? DOC_TIPO_OTRO,
    docNro: row.receptorDocNro ?? 0,
    receptorCondicionIVAId: row.receptorCondicionIVAId,
    netAmount: row.netAmount,
    ivaAmount: row.ivaAmount,
  };
}

/**
 * A voucher as a nota de crédito's "Asociado" line prints it, and as the
 * lists name the voucher a return gives back.
 */
export function asociadoOf(voucher: {
  voucherType: number;
  pointOfSale: number;
  voucherNumber: number;
}): { label: string; voucher: string } {
  return {
    label: invoiceClassLabel(voucher.voucherType),
    voucher: formatVoucher(voucher.pointOfSale, voucher.voucherNumber),
  };
}

/** Emitter data shown on the ticket header, all optional. */
export interface BusinessInfo {
  name?: string;
  address?: string;
  grossIncome?: string;
  activityStart?: string;
  /** Issuer's condition before IVA; rows saved before it existed default to monotributo. */
  ivaCondition?: "monotributo" | "responsable_inscripto";
}

/**
 * The part of an app's public settings view the ticket header is built
 * from; `configured: false` while ARCA is not set up yet.
 */
export type BusinessSettings =
  | { configured: false }
  | {
      configured: true;
      businessName?: string;
      businessAddress?: string;
      grossIncome?: string;
      activityStart?: string;
      issuerIvaCondition: BusinessInfo["ivaCondition"];
    };

/**
 * The issuer header a ticket carries, as configured now, not a snapshot
 * taken when the ticket was emitted (the fiscal fields — CUIT, point of
 * sale, CAE, amounts, items — come from the stored row). Empty while ARCA
 * is not configured, so a reprint still goes out, just without a header.
 */
export function businessInfo(settings: BusinessSettings): BusinessInfo {
  if (!settings.configured) return {};
  return {
    name: settings.businessName,
    address: settings.businessAddress,
    grossIncome: settings.grossIncome,
    activityStart: settings.activityStart,
    ivaCondition: settings.issuerIvaCondition,
  };
}

export type PaperWidth = 58 | 80;

export interface ThermalTicket {
  paperWidth: PaperWidth;
  lines: TicketLine[];
  bytes: Uint8Array;
}

export type BuildTicket = (width: PaperWidth) => ThermalTicket;

export function paperColumns(width: PaperWidth): number {
  return width === 80 ? 48 : 32;
}

function finishTicket(p: EscPosBuilder, paperWidth: PaperWidth): ThermalTicket {
  const bytes = p.feed(2).cut().build();
  return { paperWidth, lines: p.lines, bytes };
}

/**
 * A sale recorded without an ARCA invoice: what its non-fiscal ticket shows
 * besides the business header and the date.
 */
export interface PrintableSale {
  createdAt: number;
  /** Final amount in pesos. */
  amount: number;
  /** Ticket lines; when present they print above the total. */
  items?: PrintableItem[];
  globalDiscount?: PrintableGlobalDiscount;
  /**
   * Devoluciones: the non-invoiced ticket this one gives back (its emission
   * timestamp; none for a return without its sale). The ticket then titles
   * "DEVOLUCION", names the original under the date and prints the amount
   * as what was refunded.
   */
  returnOf?: { createdAt?: number };
  /** The code a register scans to find this ticket again (see lookupCodeLines). */
  lookupCode?: string;
}

/** JSON payload of the ARCA QR, versión 1 (QRespecificaciones). */
export interface ArcaQrPayload {
  fecha: string;
  cuit: number;
  ptoVta: number;
  tipoCmp: number;
  nroCmp: number;
  importe: number;
  moneda: string;
  ctz: number;
  tipoDocRec?: number;
  nroDocRec?: number;
  tipoCodAut: "A" | "E";
  codAut: number;
}

/**
 * {URL}?p={DATOS_CMP en Base64}. The key order matches the spec's example so
 * the encoded output is byte-for-byte comparable with ARCA's own documentation.
 */
export function buildArcaQrUrl(payload: ArcaQrPayload): string {
  const json = JSON.stringify({
    ver: 1,
    fecha: payload.fecha,
    cuit: payload.cuit,
    ptoVta: payload.ptoVta,
    tipoCmp: payload.tipoCmp,
    nroCmp: payload.nroCmp,
    importe: payload.importe,
    moneda: payload.moneda,
    ctz: payload.ctz,
    ...(payload.tipoDocRec !== undefined ? { tipoDocRec: payload.tipoDocRec } : {}),
    ...(payload.nroDocRec !== undefined ? { nroDocRec: payload.nroDocRec } : {}),
    tipoCodAut: payload.tipoCodAut,
    codAut: payload.codAut,
  });
  return `https://www.arca.gob.ar/fe/qr/?p=${btoa(json)}`;
}

export function invoiceQrUrl(invoice: PrintableInvoice): string {
  return buildArcaQrUrl({
    fecha: isoDateInBuenosAires(invoice.createdAt),
    cuit: invoice.cuit,
    ptoVta: invoice.pointOfSale,
    tipoCmp: invoice.voucherType,
    nroCmp: invoice.voucherNumber,
    importe: invoice.amount,
    moneda: invoice.currency,
    // The app only emits in pesos, whose cotización is 1 by definition.
    ctz: 1,
    tipoDocRec: invoice.docTipo,
    nroDocRec: invoice.docNro,
    tipoCodAut: "E",
    codAut: Number(invoice.cae),
  });
}

const VOUCHER_LETTERS: Record<number, string> = {
  1: "A",
  6: "B",
  11: "C",
  51: "A",
  3: "A",
  8: "B",
  13: "C",
  53: "A",
};

/** NC CbteTipo (§3.1); these tickets title "NOTA DE CREDITO X" instead. */
const CREDIT_NOTE_TYPES = new Set([3, 8, 13, 53]);

/**
 * CbteTipo 51/52/53/54 — the "A con leyenda" family (RG 5477, §3.1); these
 * vouchers must carry the retention leyenda regardless of emitter settings.
 */
const ALEY_TYPES = new Set([51, 52, 53, 54]);

const ISSUER_CONDITION_LABELS: Record<
  NonNullable<BusinessInfo["ivaCondition"]>,
  string
> = {
  monotributo: "Resp. Monotributo",
  responsable_inscripto: "Resp. Inscripto",
};

/** CondicionIVAReceptorId → printed label (§3.6 plus 5 = Consumidor Final). */
const RECEPTOR_CONDITION_LABELS: Record<number, string> = {
  1: "IVA Responsable Inscripto",
  5: "Consumidor Final",
  6: "Responsable Monotributo",
  13: "Monotributista Social",
  16: "Monotributo Trab. Indep. Promovido",
};

/** "15/08/2026 10:20" — explicit parts so no locale-specific "a. m." sneaks in. */
function displayDateTime(timestamp: number): string {
  const parts = new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}

function wrap(text: string, cols: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    if (current === "") current = word;
    else if (current.length + 1 + word.length <= cols) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== "") lines.push(current);
  return lines;
}

/** "left …spaces… right" on one line, or two lines when it doesn't fit. */
function pair(left: string, right: string, cols: number): string[] {
  if (left.length + right.length + 1 <= cols) {
    return [left + " ".repeat(cols - left.length - right.length) + right];
  }
  return [left, right.padStart(cols)];
}

/** "$ 1500.00": the ticket's money format, pesos with two decimals. */
function pesos(amount: number): string {
  return `$ ${amount.toFixed(2)}`;
}

/** "Promo 2x1", "Promo -20%", "Promo 2 x $ 16000.00", "Oferta $ 99.00". */
function discountRowLabel(rule: ProductDiscount): string {
  switch (rule.kind) {
    case "percent":
      return `Promo -${rule.percent}%`;
    case "price":
      return `Oferta ${pesos(rule.salePriceCents / 100)}`;
    case "nForM":
      return `Promo ${rule.buy}x${rule.pay}`;
    case "pack":
      return `Promo ${rule.units} x ${pesos(rule.packPriceCents / 100)}`;
  }
}

/** Marks what the whole-ticket discount did not reach; explained under it. */
const NO_GLOBAL_MARK = "(*)";

/**
 * "2 x Producto …… $ 300.00" per item, each with its own discount under it,
 * then a separator; nothing when empty. A line the whole-ticket discount did
 * not (fully) reach carries the mark on its discount row, the promotion
 * being what doesn't stack, or on the line itself when it has none.
 */
function itemLines(
  p: EscPosBuilder,
  items: PrintableSale["items"],
  globalDiscount: PrintableGlobalDiscount | undefined,
  cols: number,
): void {
  if (!items || items.length === 0) return;
  for (const item of items) {
    const marked =
      globalDiscount !== undefined && item.withoutGlobalDiscount === true;
    const itemMark = marked && !item.discount ? ` ${NO_GLOBAL_MARK}` : "";
    for (const line of pair(
      `${item.quantity} x ${item.description}${itemMark}`,
      pesos(item.totalAmount),
      cols,
    )) {
      p.line(line);
    }
    if (item.discount) {
      const discountMark = marked ? ` ${NO_GLOBAL_MARK}` : "";
      for (const line of pair(
        `  ${discountRowLabel(item.discount.rule)}${discountMark}`,
        `-${pesos(item.discount.amount)}`,
        cols,
      )) {
        p.line(line);
      }
    }
  }
  p.line("-".repeat(cols));
}

/**
 * The subtotal and the whole-ticket discount taken off it, then a separator.
 * When some line did not take it, the row names the amount the percentage
 * applied to ("Desc. 10% s/ $ 1500.00") and the mark on those lines is
 * explained under it, so the discount never reads as the wrong percentage
 * of the subtotal.
 */
function globalDiscountLines(
  p: EscPosBuilder,
  globalDiscount: PrintableGlobalDiscount | undefined,
  amount: number,
  items: PrintableSale["items"],
  cols: number,
): void {
  if (!globalDiscount) return;
  const label = `Desc. ${globalDiscount.percent}%`;
  const partial = items?.some((item) => item.withoutGlobalDiscount) ?? false;
  for (const line of pair(
    "Subtotal:",
    pesos(amount + globalDiscount.amount),
    cols,
  )) {
    p.line(line);
  }
  for (const line of pair(
    partial ? `${label} s/ ${pesos(globalDiscount.base)}` : `${label}:`,
    `-${pesos(globalDiscount.amount)}`,
    cols,
  )) {
    p.line(line);
  }
  if (partial) {
    const legend = `${NO_GLOBAL_MARK} No acumula el desc. ${globalDiscount.percent}%`;
    for (const l of wrap(legend, cols)) p.line(l);
  }
  p.line("-".repeat(cols));
}

/** The bold, double-height TOTAL line (or another label) followed by a separator. */
function totalLine(
  p: EscPosBuilder,
  amount: number,
  cols: number,
  paperWidth: PaperWidth,
  label = "TOTAL:",
): void {
  // Double-width halves the columns available for the total line.
  const totalSize = paperWidth === 80 ? 2 : 1;
  p.bold(true).size(totalSize, 2);
  for (const line of pair(
    label,
    `$ ${amount.toFixed(2)}`,
    Math.floor(cols / totalSize),
  )) {
    p.line(line);
  }
  p.size(1, 1).bold(false);
  p.line("-".repeat(cols));
}

/**
 * Renders the full Factura ticket (header, emitter, totals, CAE, ARCA QR and
 * legal footer) for preview and ESC/POS printing.
 */
export function buildFacturaTicket(
  invoice: PrintableInvoice,
  business: BusinessInfo,
  paperWidth: PaperWidth,
): ThermalTicket {
  const cols = paperColumns(paperWidth);
  const separator = "-".repeat(cols);
  const letter = VOUCHER_LETTERS[invoice.voucherType] ?? "";
  const p = new EscPosBuilder().init();

  const kind = CREDIT_NOTE_TYPES.has(invoice.voucherType)
    ? "NOTA DE CREDITO"
    : "FACTURA";
  p.align(1).bold(true).size(2, 2).line(`${kind} ${letter}`.trim());
  p.size(1, 1)
    .bold(false)
    .line(`ORIGINAL   Cod.: ${String(invoice.voucherType).padStart(2, "0")}`);
  if (ALEY_TYPES.has(invoice.voucherType)) {
    p.bold(true).line("OPERACION SUJETA A RETENCION").bold(false);
  }
  if (invoice.environment === "homologacion") {
    p.bold(true).line("*** HOMOLOGACION - SIN VALOR ***").bold(false);
  }
  p.line(separator);

  p.align(0);
  if (business.name) p.bold(true).line(business.name.toUpperCase()).bold(false);
  for (const line of pair(
    `CUIT: ${formatCuit(invoice.cuit)}`,
    ISSUER_CONDITION_LABELS[business.ivaCondition ?? "monotributo"],
    cols,
  )) {
    p.line(line);
  }
  if (business.address) for (const l of wrap(business.address, cols)) p.line(l);
  if (business.grossIncome) p.line(`Ing. Brutos: ${business.grossIncome}`);
  if (business.activityStart) p.line(`Inicio Actividad: ${business.activityStart}`);
  p.line(separator);

  for (const line of pair(
    `FECHA: ${displayDateTime(invoice.createdAt)}`,
    `Nro. T: ${formatVoucher(invoice.pointOfSale, invoice.voucherNumber)}`,
    cols,
  )) {
    p.line(line);
  }
  p.line(separator);

  p.line(
    `Cliente: ${receptorDocLabel(invoice.docTipo, invoice.docNro) ?? "Consumidor Final"}`,
  );
  const receptorCondition =
    RECEPTOR_CONDITION_LABELS[invoice.receptorCondicionIVAId ?? 5] ??
    "Consumidor Final";
  for (const l of wrap(`Cond. Ante IVA: ${receptorCondition}`, cols)) p.line(l);
  if (invoice.asociado) {
    for (const l of wrap(
      `Asociado: ${invoice.asociado.label} ${invoice.asociado.voucher}`,
      cols,
    )) {
      p.line(l);
    }
  }
  if (invoice.periodoAsociado) {
    for (const l of wrap(
      `Periodo asociado: ${formatIsoDate(invoice.periodoAsociado.from)} al ${formatIsoDate(invoice.periodoAsociado.to)}`,
      cols,
    )) {
      p.line(l);
    }
  }
  p.line(separator);

  itemLines(p, invoice.items, invoice.globalDiscount, cols);
  globalDiscountLines(
    p,
    invoice.globalDiscount,
    invoice.amount,
    invoice.items,
    cols,
  );

  if (invoice.netAmount !== undefined && invoice.ivaAmount !== undefined) {
    for (const line of pair(
      "Neto Gravado:",
      `$ ${invoice.netAmount.toFixed(2)}`,
      cols,
    )) {
      p.line(line);
    }
    for (const line of pair("IVA:", `$ ${invoice.ivaAmount.toFixed(2)}`, cols)) {
      p.line(line);
    }
  }

  totalLine(p, invoice.amount, cols, paperWidth);

  for (const line of pair(
    `CAE: ${invoice.cae}`,
    `VTO. CAE: ${invoice.caeExpiration ? formatYyyymmdd(invoice.caeExpiration) : "-"}`,
    cols,
  )) {
    p.line(line);
  }

  p.feed(1).align(1).qr(invoiceQrUrl(invoice), 5).feed(1);
  p.bold(true).size(2, 1).line("ARCA").size(1, 1);
  p.line("Comprobante Autorizado").bold(false);
  for (const line of wrap(
    "Esta Administracion Federal no se responsabiliza por los datos ingresados en el detalle de la operacion",
    cols,
  )) {
    p.line(line);
  }
  lookupCodeLines(p, invoice.lookupCode);

  return finishTicket(p, paperWidth);
}

/**
 * The ticket's own barcode at its foot, for the customer who comes back to
 * return or exchange something: the register scans it to open the sale,
 * however old. Nothing is printed without a code, or for one that is not
 * an even run of digits: a code must never keep the ticket from printing.
 */
function lookupCodeLines(p: EscPosBuilder, code: string | undefined) {
  if (!code || !/^(\d\d)+$/.test(code)) return;
  p.feed(1).align(1).line("Para cambios y devoluciones").code128(code);
}

/**
 * Renders the non-fiscal ticket of a sale recorded without an ARCA invoice:
 * business header, date, lines and total, with no CAE, QR or ARCA footer.
 * The "no válido como factura" legend is what makes a non-fiscal ticket
 * legal to hand over.
 */
export function buildSaleTicket(
  sale: PrintableSale,
  business: BusinessInfo,
  paperWidth: PaperWidth,
): ThermalTicket {
  const cols = paperColumns(paperWidth);
  const separator = "-".repeat(cols);
  const p = new EscPosBuilder().init();

  p.align(1).bold(true).size(2, 2).line(sale.returnOf ? "DEVOLUCION" : "TICKET");
  p.size(1, 1).line("NO VALIDO COMO FACTURA").bold(false);
  p.line(separator);

  p.align(0);
  if (business.name) p.bold(true).line(business.name.toUpperCase()).bold(false);
  if (business.address) for (const l of wrap(business.address, cols)) p.line(l);
  p.line(separator);

  p.line(`FECHA: ${displayDateTime(sale.createdAt)}`);
  if (sale.returnOf) {
    p.line(
      sale.returnOf.createdAt === undefined
        ? "Sin ticket original"
        : `Ticket original: ${displayDateTime(sale.returnOf.createdAt)}`,
    );
  }
  p.line(separator);

  itemLines(p, sale.items, sale.globalDiscount, cols);
  globalDiscountLines(p, sale.globalDiscount, sale.amount, sale.items, cols);
  totalLine(p, sale.amount, cols, paperWidth, sale.returnOf ? "REINTEGRO:" : "TOTAL:");
  lookupCodeLines(p, sale.lookupCode);

  return finishTicket(p, paperWidth);
}

/** What the end-of-day ticket prints (see buildDailyCloseTicket). */
export interface PrintableDailyClose {
  /** "13/09/2026" */
  day: string;
  tickets: number;
  revenueCents: number;
  invoicedCents: number;
  salesCents: number;
  /** Absent when the app does not record discounts; the line is left out. */
  discountCents?: number;
  /** Absent when the app does not record units (the web app bills amounts). */
  units?: number;
  /** One line per payment method, already labelled ("Efectivo"). */
  payments: { label: string; tickets: number; cents: number }[];
}

/**
 * Renders the "cierre de caja": the day's totals for the owner's records,
 * split by invoiced / non-invoiced and by payment method so the cash in the
 * drawer can be counted against the Efectivo line. Non-fiscal; nothing on
 * it goes to ARCA.
 */
export function buildDailyCloseTicket(
  close: PrintableDailyClose,
  business: BusinessInfo,
  paperWidth: PaperWidth,
): ThermalTicket {
  const cols = paperColumns(paperWidth);
  const separator = "-".repeat(cols);
  const money = (cents: number) => `$ ${(cents / 100).toFixed(2)}`;
  const p = new EscPosBuilder().init();

  p.align(1).bold(true).size(2, 2).line("CIERRE DE CAJA");
  p.size(1, 1).bold(false);
  p.line(separator);

  p.align(0);
  if (business.name) p.bold(true).line(business.name.toUpperCase()).bold(false);
  p.line(`DIA: ${close.day}`);
  p.line(`IMPRESO: ${displayDateTime(Date.now())}`);
  p.line(separator);

  for (const line of pair("Tickets:", String(close.tickets), cols)) p.line(line);
  if (close.units !== undefined) {
    for (const line of pair("Unidades:", String(close.units), cols)) p.line(line);
  }
  for (const line of pair("Facturado:", money(close.invoicedCents), cols)) p.line(line);
  for (const line of pair("Sin factura:", money(close.salesCents), cols)) p.line(line);
  if (close.discountCents !== undefined) {
    for (const line of pair("Descuentos:", money(close.discountCents), cols)) p.line(line);
  }
  p.line(separator);

  if (close.payments.length > 0) {
    p.bold(true).line("MEDIOS DE PAGO").bold(false);
    for (const payment of close.payments) {
      for (const line of pair(
        `${payment.label} (${payment.tickets})`,
        money(payment.cents),
        cols,
      )) {
        p.line(line);
      }
    }
    p.line(separator);
  }

  totalLine(p, close.revenueCents / 100, cols, paperWidth);

  return finishTicket(p, paperWidth);
}
