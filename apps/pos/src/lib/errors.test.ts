import { ConvexError, type Value } from "convex/values";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { runEffect } from "../../convex/effect";
import {
  errorMessage,
  InvalidProductError,
  posErrorOf,
  PromotionAboveListPriceError,
  ScaleTwinError,
  UNEXPECTED_ERROR_MESSAGE,
  type PosError,
} from "./errors.ts";

/**
 * What the page receives when a handler fails with `effect`: the error
 * runEffect throws, with its data passed through JSON as Convex sends it.
 */
async function received(effect: Effect.Effect<never, PosError>) {
  const thrown = await runEffect(effect).catch((error: unknown) => error);
  if (!(thrown instanceof ConvexError)) return thrown;
  return new ConvexError(JSON.parse(JSON.stringify(thrown.data)) as Value);
}

describe("runEffect", () => {
  it("returns what the effect succeeds with", async () => {
    await expect(runEffect(Effect.succeed(42))).resolves.toBe(42);
  });

  it("sends a PosError as data: its fields, never a message", async () => {
    const error = await runEffect(
      Effect.fail(
        new ScaleTwinError({
          barcode: "240456",
          twinBarcode: "210456",
          twinName: "Queso",
        }),
      ),
    ).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<Value>).data).toEqual({
      _tag: "ScaleTwinError",
      barcode: "240456",
      twinBarcode: "210456",
      twinName: "Queso",
    });
  });

  it("throws anything else as is, for Convex to log and hide", async () => {
    const bug = new Error("No autenticado.");
    await expect(runEffect(Effect.die(bug))).rejects.toBe(bug);
    await expect(
      runEffect(Effect.promise(() => Promise.reject(bug))),
    ).rejects.toBe(bug);
  });
});

describe("errorMessage", () => {
  it("words a PosError sent by a Convex function", async () => {
    const error = await received(
      Effect.fail(
        new ScaleTwinError({
          barcode: "240456",
          twinBarcode: "210456",
          twinName: "Queso",
        }),
      ),
    );
    expect(errorMessage(error)).toBe(
      "Este producto ya está cargado como 210456 (Queso): no hace falta cargarlo como 240456.",
    );
  });

  it("names the product of an import a field error refers to", async () => {
    const single = await received(
      Effect.fail(new InvalidProductError({ reason: "stock-not-integer" })),
    );
    const imported = await received(
      Effect.fail(
        new InvalidProductError({
          reason: "stock-not-integer",
          barcode: "777",
        }),
      ),
    );
    expect(errorMessage(single)).toBe("El stock debe ser un número entero.");
    expect(errorMessage(imported)).toBe(
      "777: El stock debe ser un número entero.",
    );
  });

  it("words a sale price and a pack above list price", async () => {
    const product = { productName: "Galletitas", unitPriceCents: 4000 };
    const price = await received(
      Effect.fail(
        new PromotionAboveListPriceError({
          ...product,
          offer: { kind: "price", salePriceCents: 5000 },
        }),
      ),
    );
    const pack = await received(
      Effect.fail(
        new PromotionAboveListPriceError({
          ...product,
          offer: { kind: "pack", units: 2, packPriceCents: 9000 },
        }),
      ),
    );
    expect(errorMessage(price)).toMatch(
      /^La oferta de \$\s50,00 no queda por debajo del precio de lista de «Galletitas» \(\$\s40,00\)\.$/,
    );
    expect(errorMessage(pack)).toMatch(
      /^El pack 2 x \$\s90,00 no queda por debajo de 2 unidades de «Galletitas» a precio de lista \(\$\s80,00\)\.$/,
    );
  });

  it("shows a generic line, never the raw message, for anything else", () => {
    const crash = new Error(
      "[CONVEX M(products:upsertProduct)] [Request ID: 1] Server Error",
    );
    expect(errorMessage(crash)).toBe(UNEXPECTED_ERROR_MESSAGE);
    // Data from a newer server, or another kind of ConvexError.
    expect(errorMessage(new ConvexError({ _tag: "SomethingNew" }))).toBe(
      UNEXPECTED_ERROR_MESSAGE,
    );
    expect(errorMessage(new ConvexError("texto del servidor"))).toBe(
      UNEXPECTED_ERROR_MESSAGE,
    );
  });
});

describe("posErrorOf", () => {
  it("hands the page the typed error, to offer a way out of it", async () => {
    const error = await received(
      Effect.fail(
        new ScaleTwinError({
          barcode: "240456",
          twinBarcode: "210456",
          twinName: "Queso",
        }),
      ),
    );
    const failure = posErrorOf(error);
    expect(failure).toBeInstanceOf(ScaleTwinError);
    expect(failure?._tag === "ScaleTwinError" && failure.twinBarcode).toBe(
      "210456",
    );
  });

  it("has nothing for any other failure", () => {
    expect(posErrorOf(new Error("Server Error"))).toBeUndefined();
    expect(posErrorOf(new ConvexError({ _tag: "Nope" }))).toBeUndefined();
    expect(posErrorOf(null)).toBeUndefined();
  });
});
