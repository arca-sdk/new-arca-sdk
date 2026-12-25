import { createHash } from "node:crypto";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { createArcaClient, type ArcaClient } from "./client";
import { resolveArcaEndpoints, type ArcaEnvironment } from "./environments";
import { createTransportFetch } from "./http/fetch";
import { PADRON_WSAA_SERVICE, PadronClient } from "./padron";
import { WSFE_NAMESPACE } from "./wsfe/metadata.generated";
import type { WsaaTicketCache } from "./wsaa/cache";
import { makeTicketSource } from "./wsaa/provider";

export interface ArcaCredentials {
  environment: ArcaEnvironment;
  cuit: number;
  certificatePem: string;
  privateKeyPem: string;
  privateKeyPassphrase?: string | undefined;
}

class Credentials extends Context.Service<Credentials, ArcaCredentials>()("@arca-sdk/core/Credentials") {}

interface PoolOptions {
  /** Maximum number of credential sets kept per service. Defaults to 50. */
  capacity?: number;
  fetch?: typeof globalThis.fetch;
  /** Prepare the next WSFE connection during the number lookup. Ignored with a custom fetch. */
  preconnectWsfe?: boolean;
}

function ticketSources(service: string, options: PoolOptions) {
  return Effect.runSync(
    Cache.makeWith(
      (_key: string) =>
        Effect.gen(function* () {
          const { environment, certificatePem, privateKeyPem, privateKeyPassphrase } = yield* Credentials;
          return yield* makeTicketSource({
            environment,
            service,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            certificate: certificatePem,
            privateKey: privateKeyPem,
            ...(privateKeyPassphrase === undefined ? {} : { privateKeyPassphrase }),
          });
        }),
      {
        capacity: options.capacity ?? 50,
        requireServicesAt: "lookup",
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      },
    ),
  );
}

function credentialKey(ownerId: string, config: ArcaCredentials) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        ownerId,
        config.environment,
        config.cuit,
        config.certificatePem,
        config.privateKeyPem,
        config.privateKeyPassphrase,
      ]),
    )
    .digest("hex");
}

/**
 * A server keeps one pool per application. Each service shares up to
 * `capacity` WSAA ticket sources, keyed by tenant and credentials. Only
 * the ticket and its in-flight refresh are shared. The caller's authenticated
 * store and the SOAP debug XML stay with the request that owns them.
 */
export function createArcaClientPool(options: PoolOptions = {}) {
  const wsfe = ticketSources("wsfe", options);
  const padron = ticketSources(PADRON_WSAA_SERVICE, options);

  function auth(sources: typeof wsfe, ownerId: string, config: ArcaCredentials, cache: WsaaTicketCache) {
    const source = Effect.runSync(
      Cache.get(sources, credentialKey(ownerId, config)).pipe(Effect.provideService(Credentials, config)),
    );
    return source(cache);
  }

  return {
    arca(ownerId: string, config: ArcaCredentials, cache: WsaaTicketCache): ArcaClient {
      // A spare HTTPS connection belongs to one emission, never the shared
      // WSAA ticket source or another register using the pool.
      const fetch =
        options.fetch ??
        (options.preconnectWsfe
          ? createTransportFetch(
              {},
              {
                first: `"${WSFE_NAMESPACE}FECompUltimoAutorizado"`,
                second: `"${WSFE_NAMESPACE}FECAESolicitar"`,
              },
            )
          : undefined);
      return createArcaClient({
        environment: config.environment,
        cuit: config.cuit,
        ...(fetch ? { fetch } : {}),
        auth: auth(wsfe, ownerId, config, cache),
      });
    },
    padron(ownerId: string, config: ArcaCredentials, cache: WsaaTicketCache): PadronClient {
      return new PadronClient({
        environment: config.environment,
        endpoint: resolveArcaEndpoints(config.environment).padron,
        cuit: config.cuit,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        auth: auth(padron, ownerId, config, cache),
      });
    },
  };
}
