import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { ArcaAuthError } from "../errors";
import { SoapTransport } from "../soap/transport";
import { directTextContent } from "../xml";
import { signCms, type PemInput } from "./cms";
import { createLoginTicketRequestXml } from "./tra";
import { parseLoginTicketResponse } from "./login-ticket";

const WSAA_REQUEST_NAMESPACE = "http://wsaa.view.sua.dvadac.desein.afip.gov";

export interface WsaaLoginOptions {
  endpoint: string;
  certificate: PemInput;
  privateKey: PemInput;
  privateKeyPassphrase?: string;
  fetch?: typeof globalThis.fetch;
  /** Injectable clock for tests. */
  now?: Date;
}

/**
 * Performs a full WSAA login: builds the TRA, signs it as CMS and calls the
 * `loginCms` SOAP operation (`in0` parameter), unwrapping `loginCmsReturn`.
 * All failures (including SOAP faults) surface as ArcaAuthError.
 */
export const performWsaaLogin = Effect.fn("WSAA.loginCms")(function* (
  service: string,
  options: WsaaLoginOptions,
) {
  const loginError = (cause: unknown) =>
    cause instanceof ArcaAuthError
      ? cause
      : new ArcaAuthError("WSAA loginCms failed.", {
          cause,
          endpoint: options.endpoint,
          operation: "loginCms",
        });
  const now = options.now ?? new Date(yield* Clock.currentTimeMillis);
  const signedCms = yield* Effect.try({
    try: () => signCms(createLoginTicketRequestXml({ service, now }), options),
    catch: loginError,
  });
  const transport = new SoapTransport({
    endpoint: options.endpoint,
    namespace: WSAA_REQUEST_NAMESPACE,
    soapAction: () => "",
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const result = yield* transport.invoke("loginCms", { in0: signedCms }, "loginCmsReturn").pipe(
    Effect.mapError((cause) => {
      const reason =
        cause._tag === "ArcaSoapFaultError" ? (cause.faultString ?? cause.message) : cause.message;
      return new ArcaAuthError(`WSAA loginCms failed: ${reason}`, {
        cause,
        endpoint: options.endpoint,
        operation: "loginCms",
      });
    }),
  );
  return yield* Effect.try({
    try: () => parseLoginTicketResponse(directTextContent(result)),
    catch: loginError,
  });
});
