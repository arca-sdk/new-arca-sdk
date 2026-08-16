import { describe, expect, it } from "vitest";
import { buildArcaQrUrl, isoDateInBuenosAires } from "./receipt";

describe("buildArcaQrUrl", () => {
  it("reproduces the exact example from QRespecificaciones v1", () => {
    // Input and expected Base64 taken verbatim from ARCA's spec PDF.
    const url = buildArcaQrUrl({
      fecha: "2020-10-13",
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: "DOL",
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: "E",
      codAut: 70417054367476,
    });
    expect(url).toBe(
      "https://www.arca.gob.ar/fe/qr/?p=eyJ2ZXIiOjEsImZlY2hhIjoiMjAyMC0xMC0xMyIsImN1aXQiOjMwMDAwMDAwMDA3LCJwdG9WdGEiOjEwLCJ0aXBvQ21wIjoxLCJucm9DbXAiOjk0LCJpbXBvcnRlIjoxMjEwMCwibW9uZWRhIjoiRE9MIiwiY3R6Ijo2NSwidGlwb0RvY1JlYyI6ODAsIm5yb0RvY1JlYyI6MjAwMDAwMDAwMDEsInRpcG9Db2RBdXQiOiJFIiwiY29kQXV0Ijo3MDQxNzA1NDM2NzQ3Nn0=",
    );
  });

  it("decodes back to the spec's JSON", () => {
    const url = buildArcaQrUrl({
      fecha: "2020-10-13",
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: "DOL",
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: "E",
      codAut: 70417054367476,
    });
    const encoded = new URL(url).searchParams.get("p");
    expect(JSON.parse(atob(encoded ?? ""))).toEqual({
      ver: 1,
      fecha: "2020-10-13",
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: "DOL",
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: "E",
      codAut: 70417054367476,
    });
  });
});

describe("isoDateInBuenosAires", () => {
  it("uses the UTC-3 calendar date, not the local one", () => {
    // 2020-10-14 01:00 UTC is still 2020-10-13 22:00 in Buenos Aires.
    expect(isoDateInBuenosAires(Date.UTC(2020, 9, 14, 1, 0, 0))).toBe(
      "2020-10-13",
    );
  });
});
