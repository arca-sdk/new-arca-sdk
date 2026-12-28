import { formatCents } from "@arca-sdk/core/format";
import { PRODUCT_DISCOUNT_MESSAGES, PROMOTION_NAME_MAX_LENGTH } from "@arca-sdk/core/invoice";
import { ConvexError } from "convex/values";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PRODUCT_DESCRIPTION_MAX_LENGTH } from "./store";

/**
 * The errors the Convex functions send the page on purpose: what the
 * operator asked for cannot be done, and the reason is something they can
 * fix. A function run through convex/effect fails with one of these, and it
 * crosses to the browser as the data of a ConvexError: only the tag and the
 * fields travel, never a message, and the page words it with the class's
 * `message` (see {@link errorMessage}).
 *
 * Anything else a function throws is a bug: Convex hides its message in
 * production ("Server Error") and dumps the server stack in development, so
 * the page never shows it.
 */

const INVALID_PRODUCT_MESSAGES = {
  "barcode-missing": "El código de barras es obligatorio.",
  "name-missing": "El nombre es obligatorio.",
  "price-not-positive": "El precio debe ser mayor a cero.",
  "cost-not-positive": "El costo debe ser mayor a cero.",
  "iva-rate-unknown": "Alícuota de IVA inválida.",
  "net-content-invalid":
    "El contenido debe ser una cantidad entera mayor a cero.",
  "stock-not-integer": "El stock debe ser un número entero.",
  "store-reservation": "Este producto tiene unidades reservadas en la tienda. Revisá los pedidos antes de eliminarlo o dejar de controlar su stock.",
  "store-without-price":
    "Un artículo sin precio se cobra con la etiqueta de la balanza: no se puede publicar en la tienda.",
  "store-description-too-long": `La descripción admite hasta ${PRODUCT_DESCRIPTION_MAX_LENGTH} caracteres.`,
} as const;

/** A product field the catalog does not accept. */
export class InvalidProductError extends Schema.TaggedError<InvalidProductError>()(
  "InvalidProductError",
  {
    reason: Schema.Literals([
      "barcode-missing",
      "name-missing",
      "price-not-positive",
      "cost-not-positive",
      "iva-rate-unknown",
      "net-content-invalid",
      "stock-not-integer",
      "store-reservation",
      "store-without-price",
      "store-description-too-long",
    ]),
    /** The product it refers to, when the save carried several (an import). */
    barcode: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    const message = INVALID_PRODUCT_MESSAGES[this.reason];
    return this.barcode === undefined ? message : `${this.barcode}: ${message}`;
  }
}

/** The product an editor had open was removed before its save arrived. */
export class ProductDeletedError extends Schema.TaggedError<ProductDeletedError>()(
  "ProductDeletedError",
  {},
) {
  override get message(): string {
    return "El producto se eliminó: los cambios no se guardaron.";
  }
}

/**
 * A new scale article whose PLU is already on sale under another code its
 * labels look up (see scaleTwinCodes in #/lib/barcodes). Every label of the
 * article finds it under that one, so it stays as it is.
 */
export class ScaleTwinError extends Schema.TaggedError<ScaleTwinError>()(
  "ScaleTwinError",
  {
    barcode: Schema.String,
    twinBarcode: Schema.String,
    twinName: Schema.String,
  },
) {
  override get message(): string {
    return `Este producto ya está cargado como ${this.twinBarcode} (${this.twinName}): no hace falta cargarlo como ${this.barcode}.`;
  }
}

export class ProductNotFoundError extends Schema.TaggedError<ProductNotFoundError>()(
  "ProductNotFoundError",
  { barcode: Schema.optional(Schema.String) },
) {
  override get message(): string {
    return this.barcode === undefined
      ? "Producto inexistente."
      : `El código ${this.barcode} no está en el catálogo.`;
  }
}

export class LabelBatchTooLargeError extends Schema.TaggedError<LabelBatchTooLargeError>()(
  "LabelBatchTooLargeError",
  { limit: Schema.Number },
) {
  override get message(): string {
    return `Se admiten hasta ${this.limit} productos por tanda.`;
  }
}

export class InvalidStockDeltaError extends Schema.TaggedError<InvalidStockDeltaError>()(
  "InvalidStockDeltaError",
  {},
) {
  override get message(): string {
    return "La cantidad a recibir debe ser un entero distinto de cero.";
  }
}

export class CatalogNotEmptyError extends Schema.TaggedError<CatalogNotEmptyError>()(
  "CatalogNotEmptyError",
  {},
) {
  override get message(): string {
    return "El catálogo ya tiene productos.";
  }
}

export class InvalidPromotionError extends Schema.TaggedError<InvalidPromotionError>()(
  "InvalidPromotionError",
  {
    reason: Schema.Literals([
      "name", "percent", "price", "above-list", "nForM", "pack-units", "pack-price", "pack-above-list",
    ]),
  },
) {
  override get message(): string {
    return this.reason === "name"
      ? `El nombre de la promo debe tener entre 1 y ${PROMOTION_NAME_MAX_LENGTH} caracteres.`
      : PRODUCT_DISCOUNT_MESSAGES[this.reason];
  }
}

export class PromotionTooLargeError extends Schema.TaggedError<PromotionTooLargeError>()(
  "PromotionTooLargeError",
  { limit: Schema.Number },
) {
  override get message(): string {
    return `La promo tiene más de ${this.limit} productos y la regla no se puede verificar contra todos; repartilos en varias promos.`;
  }
}

/** The promotion was deleted, or belongs to another business. */
export class PromotionNotFoundError extends Schema.TaggedError<PromotionNotFoundError>()(
  "PromotionNotFoundError",
  {},
) {
  override get message(): string {
    return "La promo ya no existe.";
  }
}

/**
 * A rule other than a percentage for an article without a price: its
 * scale labels bring the amount, and only a percentage applies to it (see
 * keptOnScaleLabel in #/lib/barcodes).
 */
export class ScaleArticlePromotionError extends Schema.TaggedError<ScaleArticlePromotionError>()(
  "ScaleArticlePromotionError",
  { productName: Schema.String },
) {
  override get message(): string {
    return `«${this.productName}» no tiene precio en el catálogo: se cobra con el importe de la etiqueta de la balanza, que solo admite promos de porcentaje.`;
  }
}

/** A sale price or a pack that does not charge less than list price. */
export class PromotionAboveListPriceError extends Schema.TaggedError<PromotionAboveListPriceError>()(
  "PromotionAboveListPriceError",
  {
    productName: Schema.String,
    unitPriceCents: Schema.Number,
    offer: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("price"),
        salePriceCents: Schema.Number,
      }),
      Schema.Struct({
        kind: Schema.Literal("pack"),
        units: Schema.Number,
        packPriceCents: Schema.Number,
      }),
    ]),
  },
) {
  override get message(): string {
    const { offer, productName, unitPriceCents } = this;
    if (offer.kind === "price") {
      return `La oferta de ${formatCents(offer.salePriceCents)} no queda por debajo del precio de lista de «${productName}» (${formatCents(unitPriceCents)}).`;
    }
    return `El pack ${offer.units} x ${formatCents(offer.packPriceCents)} no queda por debajo de ${offer.units} unidades de «${productName}» a precio de lista (${formatCents(offer.units * unitPriceCents)}).`;
  }
}

/** Every error a Convex function sends the page; see the top of this file. */
export const PosError = Schema.Union([
  InvalidProductError,
  ProductNotFoundError,
  InvalidStockDeltaError,
  LabelBatchTooLargeError,
  CatalogNotEmptyError,
  InvalidPromotionError,
  PromotionTooLargeError,
  ProductDeletedError,
  ScaleTwinError,
  PromotionNotFoundError,
  ScaleArticlePromotionError,
  PromotionAboveListPriceError,
]);
export type PosError = typeof PosError.Type;

const decodePosError = Schema.decodeUnknownOption(PosError);

/** Shown for any failure that is not a {@link PosError}. */
export const UNEXPECTED_ERROR_MESSAGE =
  "Ocurrió un error inesperado. Probá de nuevo.";

/**
 * The {@link PosError} a failed call to a Convex function run through
 * convex/effect carries, for a page that offers a way out of it; undefined
 * for any other failure.
 */
export function posErrorOf(error: unknown): PosError | undefined {
  if (!(error instanceof ConvexError)) return undefined;
  return Option.getOrUndefined(decodePosError(error.data));
}

/**
 * What to show the operator when a call to a Convex function run through
 * convex/effect fails: the wording of its {@link PosError}, or a generic
 * line for anything else. The Convex client already logs every failed call
 * to the console, with the server's message, for whoever is debugging.
 */
export function errorMessage(error: unknown): string {
  return posErrorOf(error)?.message ?? UNEXPECTED_ERROR_MESSAGE;
}
