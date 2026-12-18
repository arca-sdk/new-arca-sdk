/**
 * A scripted WSFE (ARCA's electronic invoicing web service) for tests of
 * the apps' emission code: one series of vouchers per (point of sale, type),
 * FECAESolicitar authorizing the next number, FECompConsultar finding what
 * was authorized, and switches for the ways ARCA goes silent — every call
 * failing on the connection, as servicios1.afip.gov.ar did on 2026-11-26,
 * or a voucher authorized whose answer never makes it back.
 *
 * It imports nothing from @arca-sdk/core: the test hands in how a failed
 * connection is thrown (an ArcaNetworkError, as the SDK's transport throws
 * it) and casts `client` to its WsfeClient.
 */

interface Detail {
  CbteDesde: number;
  CbteHasta: number;
  DocTipo: number;
  DocNro: number;
  ImpTotal: number;
  [field: string]: unknown;
}

interface SolicitarRequest {
  FeCAEReq?: {
    FeCabReq?: { PtoVta: number; CbteTipo: number };
    FeDetReq?: { FECAEDetRequest?: Detail[] };
  };
}

interface ConsultarRequest {
  FeCompConsReq?: { PtoVta: number; CbteTipo: number; CbteNro: number };
}

export class FakeWsfe {
  /** Every call fails on the connection, as during an outage. */
  down = false;
  /** The next FECAESolicitar is authorized, and then the connection drops. */
  loseNextAnswer = false;
  /** The next FECAESolicitar is rejected with this error. */
  rejectNext: { Code: number; Msg: string } | undefined;
  /** What ARCA authorized, by `pointOfSale-voucherType-number`. */
  readonly authorized = new Map<string, Detail & { CAE: string }>();
  /** The last number authorized per `pointOfSale-voucherType`. */
  readonly last = new Map<string, number>();
  /** How many FECAESolicitar reached ARCA. */
  solicitudes = 0;

  constructor(private readonly connectionReset: (operation: string) => Error) {}

  private guard(operation: string): void {
    if (this.down) throw this.connectionReset(operation);
  }

  readonly client = {
    FEDummy: async () => {
      this.guard("FEDummy");
      return { AppServer: "OK", DbServer: "OK", AuthServer: "OK" };
    },
    FECompUltimoAutorizado: async ({ PtoVta, CbteTipo }: { PtoVta: number; CbteTipo: number }) => {
      this.guard("FECompUltimoAutorizado");
      return { PtoVta, CbteTipo, CbteNro: this.last.get(`${PtoVta}-${CbteTipo}`) ?? 0 };
    },
    FECAESolicitar: async ({ FeCAEReq }: SolicitarRequest) => {
      this.guard("FECAESolicitar");
      this.solicitudes += 1;
      const { PtoVta, CbteTipo } = FeCAEReq!.FeCabReq!;
      const detail = FeCAEReq!.FeDetReq!.FECAEDetRequest![0]!;
      const series = `${PtoVta}-${CbteTipo}`;
      if (this.rejectNext) {
        const error = this.rejectNext;
        this.rejectNext = undefined;
        return {
          FeDetResp: { FECAEDetResponse: [{ ...detail, Resultado: "R" }] },
          Errors: { Err: [error] },
        };
      }
      const number = detail.CbteDesde;
      if (number !== (this.last.get(series) ?? 0) + 1) {
        return {
          FeDetResp: { FECAEDetResponse: [{ ...detail, Resultado: "R" }] },
          Errors: { Err: [{ Code: 10016, Msg: "El número no es el próximo a autorizar." }] },
        };
      }
      const CAE = `7000000000${String(number).padStart(4, "0")}`;
      this.last.set(series, number);
      this.authorized.set(`${series}-${number}`, { ...detail, CAE });
      if (this.loseNextAnswer) {
        // Authorized at ARCA; the answer never makes it back.
        this.loseNextAnswer = false;
        this.down = true;
        throw this.connectionReset("FECAESolicitar");
      }
      return {
        FeDetResp: {
          FECAEDetResponse: [{ ...detail, Resultado: "A", CAE, CAEFchVto: "20261207" }],
        },
      };
    },
    FECompConsultar: async ({ FeCompConsReq }: ConsultarRequest) => {
      this.guard("FECompConsultar");
      const { PtoVta, CbteTipo, CbteNro } = FeCompConsReq!;
      const found = this.authorized.get(`${PtoVta}-${CbteTipo}-${CbteNro}`);
      if (!found) {
        return { Errors: { Err: [{ Code: 602, Msg: "No existen datos en nuestros registros" }] } };
      }
      return {
        ResultGet: {
          ...found,
          PtoVta,
          CbteTipo,
          Resultado: "A",
          CodAutorizacion: found.CAE,
          EmisionTipo: "CAE",
          FchVto: "20261207",
        },
      };
    },
  };
}
