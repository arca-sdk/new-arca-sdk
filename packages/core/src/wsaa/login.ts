import { ArcaAuthError, ArcaSdkError, ArcaSoapFaultError } from "../errors";
import { SoapTransport } from "../soap/transport";
import { directTextContent } from "../xml";
import { signCms, type PemInput } from "./cms";
import { createLoginTicketRequestXml } from "./tra";
import { parseLoginTicketResponse, type WsaaLoginTicket } from "./login-ticket";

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
export async function performWsaaLogin(service: string, options: WsaaLoginOptions): Promise<WsaaLoginTicket> {
  const traXml = createLoginTicketRequestXml(
    options.now === undefined ? { service } : { service, now: options.now },
  );
  const signedCms = signCms(traXml, {
    certificate: options.certificate,
    privateKey: options.privateKey,
    ...(options.privateKeyPassphrase === undefined ? {} : { privateKeyPassphrase: options.privateKeyPassphrase }),
  });
  const transport = new SoapTransport({
    endpoint: options.endpoint,
    namespace: WSAA_REQUEST_NAMESPACE,
    soapAction: () => "",
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  try {
    const resultElement = await transport.invoke("loginCms", { in0: signedCms }, "loginCmsReturn");
    const loginCmsReturn = directTextContent(resultElement);

    return parseLoginTicketResponse(loginCmsReturn);
  } catch (error) {
    if (error instanceof ArcaAuthError) {
      throw error;
    }

    if (error instanceof ArcaSoapFaultError) {
      throw new ArcaAuthError(`WSAA loginCms failed: ${error.faultString ?? error.message}`, {
        cause: error,
        endpoint: options.endpoint,
        operation: "loginCms",
      });
    }

    if (error instanceof ArcaSdkError) {
      throw new ArcaAuthError(`WSAA loginCms failed: ${error.message}`, {
        cause: error,
        endpoint: options.endpoint,
        operation: "loginCms",
      });
    }

    throw new ArcaAuthError("WSAA loginCms failed.", {
      cause: error,
      endpoint: options.endpoint,
      operation: "loginCms",
    });
  }
}
