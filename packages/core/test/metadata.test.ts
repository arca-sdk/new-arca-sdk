import { describe, expect, it } from "vitest";
import { WSFE_COMPLEX_TYPES, WSFE_OPERATION_RESULT_TYPES } from "../src/wsfe/metadata.generated";

const ALL_OPERATIONS = [
  "FECAESolicitar",
  "FECompTotXRequest",
  "FEDummy",
  "FECompUltimoAutorizado",
  "FECompConsultar",
  "FECAEARegInformativo",
  "FECAEASolicitar",
  "FECAEASinMovimientoConsultar",
  "FECAEASinMovimientoInformar",
  "FECAEAConsultar",
  "FEParamGetCotizacion",
  "FEParamGetTiposTributos",
  "FEParamGetTiposMonedas",
  "FEParamGetTiposIva",
  "FEParamGetTiposOpcional",
  "FEParamGetTiposConcepto",
  "FEParamGetPtosVenta",
  "FEParamGetTiposCbte",
  "FEParamGetCondicionIvaReceptor",
  "FEParamGetTiposDoc",
  "FEParamGetTiposPaises",
  "FEParamGetActividades",
] as const;

describe("WSFE generated metadata", () => {
  it("covers all 22 operations with request fields and a known result type", () => {
    expect(Object.keys(WSFE_OPERATION_RESULT_TYPES).sort()).toEqual([...ALL_OPERATIONS].sort());

    for (const operation of ALL_OPERATIONS) {
      expect(WSFE_COMPLEX_TYPES[operation], `request fields for ${operation}`).toBeDefined();
      const resultType = WSFE_OPERATION_RESULT_TYPES[operation];

      expect(resultType, `result type for ${operation}`).toBeTypeOf("string");
      expect(WSFE_COMPLEX_TYPES[resultType ?? ""], `complex type ${resultType}`).toBeDefined();
    }
  });

  it("marks every ArrayOf* wrapper field as an array", () => {
    const arrayWrappers = Object.entries(WSFE_COMPLEX_TYPES).filter(([name]) => name.startsWith("ArrayOf"));

    expect(arrayWrappers.length).toBeGreaterThanOrEqual(15);

    for (const [name, fields] of arrayWrappers) {
      const entries = Object.entries(fields);

      expect(entries.length, `fields of ${name}`).toBeGreaterThan(0);

      for (const [fieldName, meta] of entries) {
        expect(meta.array, `${name}.${fieldName} must be an array`).toBe(true);
      }
    }
  });

  it("array-ifies the critical response collections", () => {
    expect(WSFE_COMPLEX_TYPES.ArrayOfFECAEDetResponse?.FECAEDetResponse).toEqual({
      array: true,
      complexType: "FECAEDetResponse",
    });
    expect(WSFE_COMPLEX_TYPES.ArrayOfErr?.Err).toEqual({ array: true, complexType: "Err" });
    expect(WSFE_COMPLEX_TYPES.ArrayOfObs?.Obs).toEqual({ array: true, complexType: "Obs" });
    expect(WSFE_COMPLEX_TYPES.ArrayOfEvt?.Evt).toEqual({ array: true, complexType: "Evt" });
    expect(WSFE_COMPLEX_TYPES.ArrayOfCbteTipo?.CbteTipo).toEqual({ array: true, complexType: "CbteTipo" });
    expect(WSFE_COMPLEX_TYPES.ArrayOfPtoVenta?.PtoVenta).toEqual({ array: true, complexType: "PtoVenta" });
  });

  it("coerces numeric fields and keeps date strings as strings", () => {
    expect(WSFE_COMPLEX_TYPES.FERecuperaLastCbteResponse?.CbteNro).toEqual({ primitive: "number" });
    expect(WSFE_COMPLEX_TYPES.Err?.Code).toEqual({ primitive: "number" });
    expect(WSFE_COMPLEX_TYPES.Cotizacion?.MonCotiz).toEqual({ primitive: "number" });
    // Dates stay as the yyyymmdd strings ARCA returns.
    expect(WSFE_COMPLEX_TYPES.FECAEDetResponse?.CAEFchVto).toEqual({ primitive: "string" });
    expect(WSFE_COMPLEX_TYPES.FECAEDetResponse?.CbteFch).toEqual({ primitive: "string" });
  });

  it("flattens extension bases into derived types", () => {
    // FECAEDetResponse extends FEDetResponse: base fields must be present.
    expect(WSFE_COMPLEX_TYPES.FECAEDetResponse?.Concepto).toEqual({ primitive: "number" });
    expect(WSFE_COMPLEX_TYPES.FECAEDetResponse?.DocNro).toEqual({ primitive: "number" });
    expect(WSFE_COMPLEX_TYPES.FECAEDetResponse?.Observaciones).toEqual({ complexType: "ArrayOfObs" });
    expect(WSFE_COMPLEX_TYPES.FECAEDetResponse?.CAE).toEqual({ primitive: "string" });
    // FECAECabResponse extends FECabResponse.
    expect(WSFE_COMPLEX_TYPES.FECAECabResponse?.Cuit).toEqual({ primitive: "number" });
    expect(WSFE_COMPLEX_TYPES.FECAECabResponse?.Resultado).toEqual({ primitive: "string" });
  });
});
