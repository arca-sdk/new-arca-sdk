import { describe, expect, it, vi } from "vitest";
import {
  ArcaAmbiguousEmissionError,
  ArcaAuthError,
  ArcaConfigurationError,
  ArcaEmissionPendingError,
  ArcaNetworkError,
  ArcaSoapFaultError,
  createArcaClient,
  emitVoucher,
  findAuthorizedVoucher,
  underEmissionClaim,
} from "../src";
import type {
  EmissionClaim,
  FECAESolicitarResponse,
  FECompConsultarResponse,
  VoucherDetail,
  VoucherIdentity,
  WsfeClient,
} from "../src";

const DETAIL: VoucherDetail = {
  Concepto: 1,
  DocTipo: 99,
  DocNro: 0,
  CbteFch: "20260918",
  ImpTotal: 1210.5,
  ImpTotConc: 0,
  ImpNeto: 1210.5,
  ImpOpEx: 0,
  ImpTrib: 0,
  ImpIVA: 0,
  MonId: "PES",
  MonCotiz: 1,
  CondicionIVAReceptorId: 5,
};
const REQUEST = { pointOfSale: 3, voucherType: 11, detail: DETAIL };
const VOUCHER_43: VoucherIdentity = { pointOfSale: 3, voucherType: 11, voucherNumber: 43 };

const APPROVED: FECAESolicitarResponse = {
  FeDetResp: {
    FECAEDetResponse: [
      {
        Concepto: 1,
        DocTipo: 99,
        DocNro: 0,
        CbteDesde: 43,
        CbteHasta: 43,
        Resultado: "A",
        CAE: "70000000000002",
        CAEFchVto: "20260928",
      },
    ],
  },
};
const REJECTED_10016: FECAESolicitarResponse = {
  FeDetResp: {
    FECAEDetResponse: [
      {
        Concepto: 1,
        DocTipo: 99,
        DocNro: 0,
        CbteDesde: 43,
        CbteHasta: 43,
        Resultado: "R",
        Observaciones: { Obs: [{ Code: 10016, Msg: "El numero no es el proximo a autorizar" }] },
      },
    ],
  },
};
const NOT_FOUND: FECompConsultarResponse = {
  Errors: { Err: [{ Code: 602, Msg: "No existen datos en nuestros registros" }] },
};

function consulted(overrides: Partial<NonNullable<FECompConsultarResponse["ResultGet"]>> = {}) {
  return {
    ResultGet: {
      ...DETAIL,
      CbteDesde: 43,
      CbteHasta: 43,
      PtoVta: 3,
      CbteTipo: 11,
      Resultado: "A",
      CodAutorizacion: "70000000000002",
      FchVto: "20260928",
      ...overrides,
    },
  } satisfies FECompConsultarResponse;
}

function fakeWsfe(handlers: {
  last?: number;
  solicitar?: () => Promise<FECAESolicitarResponse>;
  consultar?: () => Promise<FECompConsultarResponse>;
}) {
  const wsfe = {
    FECompUltimoAutorizado: vi.fn(async () => ({ PtoVta: 3, CbteTipo: 11, CbteNro: handlers.last ?? 42 })),
    FECAESolicitar: vi.fn(handlers.solicitar ?? (async () => APPROVED)),
    FECompConsultar: vi.fn(handlers.consultar ?? (async () => NOT_FOUND)),
  };
  return { wsfe, client: wsfe as unknown as WsfeClient };
}

const networkError = () => new ArcaNetworkError("socket hang up");

describe("emitVoucher", () => {
  it("serializes assigned voucher numbers before the date and totals", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(
        "<Envelope><Body><FECompUltimoAutorizadoResult><CbteNro>42</CbteNro></FECompUltimoAutorizadoResult></Body></Envelope>",
      ))
      .mockResolvedValueOnce(new Response(
        "<Envelope><Body><FECAESolicitarResult><Errors><Err><Code>10016</Code></Err></Errors></FECAESolicitarResult></Body></Envelope>",
      ));
    const { wsfe } = createArcaClient({
      environment: "homologacion", cuit: 20_123_456_786, auth: { token: "t", sign: "s" }, fetch,
    });
    await emitVoucher(wsfe, REQUEST);
    expect(wsfe.lastRequestXml).toContain(
      "<DocNro>0</DocNro><CbteDesde>43</CbteDesde><CbteHasta>43</CbteHasta><CbteFch>20260918</CbteFch><ImpTotal>",
    );
  });

  it("rejects an invalid receiver condition before numbering or recording an attempt", async () => {
    const { client, wsfe } = fakeWsfe({});
    const onAttempt = vi.fn();
    await expect(emitVoucher(client, {
      ...REQUEST, detail: { ...DETAIL, CondicionIVAReceptorId: 0 },
    }, { onAttempt })).rejects.toBeInstanceOf(ArcaConfigurationError);
    expect(wsfe.FECompUltimoAutorizado).not.toHaveBeenCalled();
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it("submits and reconciles the original details if the caller edits them during numbering", async () => {
    const invoice = { Tipo: 11, PtoVta: 3, Nro: 7 };
    const original = { ...DETAIL, CbtesAsoc: { CbteAsoc: [{ ...invoice }] } };
    const detail = { ...DETAIL, CbtesAsoc: { CbteAsoc: [invoice] } };
    const { client } = fakeWsfe({
      solicitar: async () => ({}),
      consultar: async () => consulted({ ...original, CbteTipo: 13 }),
    });

    const pending = emitVoucher(client, { pointOfSale: 3, voucherType: 13, detail });
    detail.CondicionIVAReceptorId = 0;
    invoice.Nro = 8;

    await expect(pending).resolves.toMatchObject({ status: "approved", reconciled: true });
    const sent = vi.mocked(client.FECAESolicitar).mock.calls[0]?.[0].FeCAEReq?.FeDetReq.FECAEDetRequest;
    expect(sent).toEqual([{ ...original, CbteDesde: 43, CbteHasta: 43 }]);
  });

  it("numbers the voucher after the last authorized one and returns the CAE", async () => {
    const { wsfe, client } = fakeWsfe({});
    const onAttempt = vi.fn();

    const emission = await emitVoucher(client, REQUEST, { onAttempt });

    expect(emission).toEqual({
      voucher: VOUCHER_43,
      status: "approved",
      cae: "70000000000002",
      caeExpiration: "20260928",
      errors: [],
      observations: [],
      reconciled: false,
    });
    expect(onAttempt).toHaveBeenCalledWith(VOUCHER_43);
    expect(wsfe.FECAESolicitar).toHaveBeenCalledWith({
      FeCAEReq: {
        FeCabReq: { CantReg: 1, PtoVta: 3, CbteTipo: 11 },
        FeDetReq: { FECAEDetRequest: [{ ...DETAIL, CbteDesde: 43, CbteHasta: 43 }] },
      },
    });
    expect(wsfe.FECompConsultar).not.toHaveBeenCalled();
  });

  it("sends nothing when the attempt cannot be persisted", async () => {
    const { wsfe, client } = fakeWsfe({});

    await expect(
      emitVoucher(client, REQUEST, {
        onAttempt: () => {
          throw new Error("convex down");
        },
      }),
    ).rejects.toThrow("convex down");
    expect(wsfe.FECAESolicitar).not.toHaveBeenCalled();
  });

  it("reports a rejection without looking the voucher up", async () => {
    const { wsfe, client } = fakeWsfe({ solicitar: async () => REJECTED_10016 });

    const emission = await emitVoucher(client, REQUEST);

    expect(emission.status).toBe("rejected");
    expect(emission.observations).toEqual([{ code: 10016, msg: "El numero no es el proximo a autorizar" }]);
    expect(wsfe.FECompConsultar).not.toHaveBeenCalled();
  });

  it("treats request-level errors as a rejection", async () => {
    const { client } = fakeWsfe({
      solicitar: async () => ({ Errors: { Err: [{ Code: 600, Msg: "ValidacionDeToken" }] } }),
    });

    const emission = await emitVoucher(client, REQUEST);

    expect(emission).toMatchObject({ status: "rejected", errors: [{ code: 600, msg: "ValidacionDeToken" }] });
  });

  it("recovers the CAE when the answer is lost but ARCA authorized the voucher", async () => {
    const { client } = fakeWsfe({
      solicitar: async () => {
        throw networkError();
      },
      consultar: async () => consulted(),
    });

    const emission = await emitVoucher(client, REQUEST);

    expect(emission).toMatchObject({
      voucher: VOUCHER_43,
      status: "approved",
      cae: "70000000000002",
      caeExpiration: "20260928",
      reconciled: true,
    });
  });

  it("is ambiguous when the answer is lost and ARCA does not hold the voucher yet", async () => {
    const { client } = fakeWsfe({
      solicitar: async () => {
        throw networkError();
      },
    });

    const error = await emitVoucher(client, REQUEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ArcaAmbiguousEmissionError);
    expect((error as ArcaAmbiguousEmissionError).voucher).toEqual(VOUCHER_43);
  });

  it("is ambiguous when the answer is lost and the lookup fails too", async () => {
    const { client } = fakeWsfe({
      solicitar: async () => {
        throw networkError();
      },
      consultar: async () => {
        throw networkError();
      },
    });

    await expect(emitVoucher(client, REQUEST)).rejects.toBeInstanceOf(ArcaAmbiguousEmissionError);
  });

  it("looks the voucher up when the response carries neither a result nor errors", async () => {
    const { wsfe, client } = fakeWsfe({ solicitar: async () => ({}), consultar: async () => consulted() });

    const emission = await emitVoucher(client, REQUEST);

    expect(emission).toMatchObject({ status: "approved", reconciled: true });
    expect(wsfe.FECompConsultar).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty response once ARCA confirms it holds no such voucher", async () => {
    const { client } = fakeWsfe({ solicitar: async () => ({}) });

    const emission = await emitVoucher(client, REQUEST);

    expect(emission).toMatchObject({ status: "rejected", reconciled: false });
  });

  it("rethrows a SOAP fault once ARCA confirms it holds no such voucher", async () => {
    const fault = new ArcaSoapFaultError("soap:Server");
    const { client } = fakeWsfe({
      solicitar: async () => {
        throw fault;
      },
    });

    await expect(emitVoucher(client, REQUEST)).rejects.toBe(fault);
  });

  it("rethrows auth failures untouched: nothing was sent", async () => {
    const authError = new ArcaAuthError("WSAA loginCms failed");
    const { wsfe, client } = fakeWsfe({
      solicitar: async () => {
        throw authError;
      },
    });

    await expect(emitVoucher(client, REQUEST)).rejects.toBe(authError);
    expect(wsfe.FECompConsultar).not.toHaveBeenCalled();
  });

  describe("with a prior attempt", () => {
    it("returns the prior voucher instead of a second one when ARCA authorized it", async () => {
      const { wsfe, client } = fakeWsfe({ last: 43, consultar: async () => consulted() });
      const onAttempt = vi.fn();

      const emission = await emitVoucher(client, REQUEST, { priorAttempt: VOUCHER_43, onAttempt });

      expect(emission).toMatchObject({ voucher: VOUCHER_43, status: "approved", reconciled: true });
      expect(wsfe.FECAESolicitar).not.toHaveBeenCalled();
      expect(onAttempt).not.toHaveBeenCalled();
    });

    it("skips the lookup when the series never reached the prior number", async () => {
      const { wsfe, client } = fakeWsfe({ last: 42 });

      const emission = await emitVoucher(client, REQUEST, { priorAttempt: VOUCHER_43 });

      expect(emission).toMatchObject({ voucher: VOUCHER_43, status: "approved", reconciled: false });
      expect(wsfe.FECompConsultar).not.toHaveBeenCalled();
    });

    it("emits the next number when the prior one went to a different voucher", async () => {
      const { wsfe, client } = fakeWsfe({ last: 43, consultar: async () => consulted({ ImpTotal: 99 }) });

      const emission = await emitVoucher(client, REQUEST, { priorAttempt: VOUCHER_43 });

      expect(emission.voucher.voucherNumber).toBe(44);
      expect(wsfe.FECAESolicitar).toHaveBeenCalledTimes(1);
    });

    it("emits the next number when the prior one is recorded as another operation's", async () => {
      // Same receiver and total: ARCA's data alone cannot tell the two sales apart.
      const { wsfe, client } = fakeWsfe({ last: 43, consultar: async () => consulted() });
      const isRecordedElsewhere = vi.fn(async () => true);

      const emission = await emitVoucher(client, REQUEST, { priorAttempt: VOUCHER_43, isRecordedElsewhere });

      expect(isRecordedElsewhere).toHaveBeenCalledWith(VOUCHER_43);
      expect(emission).toMatchObject({ status: "approved", reconciled: false });
      expect(emission.voucher.voucherNumber).toBe(44);
      expect(wsfe.FECAESolicitar).toHaveBeenCalledTimes(1);
    });

    it("refuses to emit while the prior attempt cannot be looked up", async () => {
      const { wsfe, client } = fakeWsfe({
        last: 43,
        consultar: async () => {
          throw networkError();
        },
      });

      const error = await emitVoucher(client, REQUEST, { priorAttempt: VOUCHER_43 }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ArcaAmbiguousEmissionError);
      expect((error as ArcaAmbiguousEmissionError).voucher).toEqual(VOUCHER_43);
      expect(wsfe.FECAESolicitar).not.toHaveBeenCalled();
    });

    it("adopts the prior attempt when it was authorized while the repeat was on its way", async () => {
      const { client } = fakeWsfe({
        last: 42,
        solicitar: async () => REJECTED_10016,
        consultar: async () => consulted(),
      });

      const emission = await emitVoucher(client, REQUEST, { priorAttempt: VOUCHER_43 });

      expect(emission).toMatchObject({ voucher: VOUCHER_43, status: "approved", reconciled: true });
    });
  });
});

describe("findAuthorizedVoucher", () => {
  it("does not take a voucher crediting another invoice for the one asked about", async () => {
    const asoc = (Nro: number) => ({ CbtesAsoc: { CbteAsoc: [{ Tipo: 11, PtoVta: 3, Nro }] } });
    const { client } = fakeWsfe({ consultar: async () => consulted(asoc(7)) });

    expect(await findAuthorizedVoucher(client, VOUCHER_43, { ...DETAIL, ...asoc(8) })).toBeUndefined();
    expect(await findAuthorizedVoucher(client, VOUCHER_43, { ...DETAIL, ...asoc(7) })).toMatchObject({
      status: "approved",
    });
  });

  it("throws on lookup errors other than 'not found'", async () => {
    const { client } = fakeWsfe({
      consultar: async () => ({ Errors: { Err: [{ Code: 501, Msg: "Error interno de base de datos" }] } }),
    });

    await expect(findAuthorizedVoucher(client, VOUCHER_43, DETAIL)).rejects.toThrow("[501]");
  });
});

describe("underEmissionClaim", () => {
  const fail = (): never => {
    throw new Error("nothing was recorded");
  };

  function fakeStore(claim: EmissionClaim<string>) {
    return {
      claim: vi.fn(async () => claim),
      noteAttempt: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
  }

  it("replays the recorded voucher without running", async () => {
    const store = fakeStore({ state: "recorded", invoice: "row" });
    const run = vi.fn();

    expect(await underEmissionClaim(store, (row) => `replayed ${row}`, run)).toBe("replayed row");
    expect(run).not.toHaveBeenCalled();
  });

  it("translates recoverable errors thrown while replaying a recorded voucher", async () => {
    const store = fakeStore({ state: "recorded", invoice: "row" });
    const cause = new ArcaEmissionPendingError("pending");
    const onRecorded = () => {
      throw cause;
    };
    const messages = { pending: "en curso", ambiguous: "sin confirmar" };
    await expect(underEmissionClaim(store, onRecorded, vi.fn(), messages)).rejects.toMatchObject({
      message: messages.pending,
      cause,
    });
    expect(store.release).not.toHaveBeenCalled();
  });

  it("refuses a claim another request holds", async () => {
    const store = fakeStore({ state: "pending" });

    await expect(underEmissionClaim(store, String, vi.fn())).rejects.toBeInstanceOf(ArcaEmissionPendingError);
    expect(store.release).not.toHaveBeenCalled();
  });

  it("notes the attempt before emitting and hands a prior attempt to emitVoucher", async () => {
    const store = fakeStore({ state: "claimed", token: 7, priorAttempt: VOUCHER_43 });
    const { wsfe, client } = fakeWsfe({ last: 43, consultar: async () => consulted({ ImpTotal: 99 }) });

    const emission = await underEmissionClaim(store, fail, (emit) => emit(client, REQUEST));

    expect(wsfe.FECompConsultar).toHaveBeenCalledTimes(1);
    expect(store.noteAttempt).toHaveBeenCalledWith({ ...VOUCHER_43, voucherNumber: 44 }, 7);
    expect(emission).toMatchObject({ status: "approved" });
    expect(store.release).not.toHaveBeenCalled();
  });

  it("releases the claim when the run fails before ARCA answered", async () => {
    const store = fakeStore({ state: "claimed", token: 7 });

    await expect(
      underEmissionClaim(store, String, async () => {
        throw new Error("invalid cart");
      }),
    ).rejects.toThrow("invalid cart");
    expect(store.release).toHaveBeenCalledTimes(1);
  });

  it("keeps the original error even if releasing the claim fails", async () => {
    const store = fakeStore({ state: "claimed", token: 7 });
    store.release.mockRejectedValue(new Error("store down"));
    const failure = new Error("invalid cart");
    await expect(underEmissionClaim(store, String, async () => { throw failure; })).rejects.toBe(failure);
    expect(store.release).toHaveBeenCalledWith(7);
  });

  it("releases the claim on an ambiguous emission, so the store keeps the attempt", async () => {
    const store = fakeStore({ state: "claimed", token: 7 });
    const { client } = fakeWsfe({
      solicitar: async () => {
        throw networkError();
      },
    });

    await expect(underEmissionClaim(store, fail, (emit) => emit(client, REQUEST))).rejects.toBeInstanceOf(
      ArcaAmbiguousEmissionError,
    );
    expect(store.noteAttempt).toHaveBeenCalledWith(VOUCHER_43, 7);
    expect(store.release).toHaveBeenCalledWith(7);
  });

  it("sends nothing once its claim was taken over", async () => {
    // The store refuses the attempt of a request whose token is stale.
    const store = fakeStore({ state: "claimed", token: 7 });
    store.noteAttempt.mockRejectedValue(new Error("claim taken over"));
    const { wsfe, client } = fakeWsfe({});

    await expect(underEmissionClaim(store, fail, (emit) => emit(client, REQUEST))).rejects.toThrow(
      "claim taken over",
    );
    expect(wsfe.FECAESolicitar).not.toHaveBeenCalled();
  });

  it("asks the store whether a voucher found at ARCA is another operation's", async () => {
    const store = {
      ...fakeStore({ state: "claimed", token: 7, priorAttempt: VOUCHER_43 }),
      isRecordedElsewhere: vi.fn(async () => true),
    };
    const { client } = fakeWsfe({ last: 43, consultar: async () => consulted() });

    const emission = await underEmissionClaim(store, fail, (emit) => emit(client, REQUEST));

    expect(store.isRecordedElsewhere).toHaveBeenCalledWith(VOUCHER_43);
    expect(emission.voucher.voucherNumber).toBe(44);
  });

  it("reports the two recoverable failures in the caller's words", async () => {
    const messages = { pending: "en curso", ambiguous: "sin confirmar" };
    const { client } = fakeWsfe({
      solicitar: async () => {
        throw networkError();
      },
    });

    await expect(underEmissionClaim(fakeStore({ state: "pending" }), fail, vi.fn(), messages)).rejects.toThrow(
      "en curso",
    );
    const error = await underEmissionClaim(
      fakeStore({ state: "claimed", token: 7 }),
      fail,
      (emit) => emit(client, REQUEST),
      messages,
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ message: "sin confirmar" });
    expect((error as Error).cause).toBeInstanceOf(ArcaAmbiguousEmissionError);
  });

  it("leaves the claim alone when recording fails after ARCA answered", async () => {
    const store = fakeStore({ state: "claimed", token: 7 });
    const { client } = fakeWsfe({});

    await expect(
      underEmissionClaim(store, String, async (emit) => {
        await emit(client, REQUEST);
        throw new Error("convex down");
      }),
    ).rejects.toThrow("convex down");
    expect(store.release).not.toHaveBeenCalled();
  });
});
