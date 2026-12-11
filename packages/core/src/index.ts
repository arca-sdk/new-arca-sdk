// Environments
export { ARCA_ENDPOINTS, resolveArcaEndpoints } from "./environments";
export type { ArcaEnvironment, ArcaEnvironmentEndpoints } from "./environments";

// Auth
export { isArcaAuthProvider, resolveAuthTicket } from "./auth";
export type { ArcaAuthInput, ArcaAuthProvider, ArcaAuthTicket } from "./auth";

// CUIT
export { normalizeCuit } from "./cuit";
export type { ArcaCuit } from "./cuit";

// Errors
export {
  ArcaAuthError,
  ArcaConfigurationError,
  ArcaNetworkError,
  ArcaSdkError,
  ArcaSoapFaultError,
  ArcaUnexpectedResponseError,
  describeErrorChain,
  unreachableArcaError,
} from "./errors";
export type {
  ArcaErrorOptions,
  ArcaSoapFaultErrorOptions,
  ArcaUnexpectedResponseErrorOptions,
  DescribeErrorChainOptions,
} from "./errors";

// HTTP / TLS
export { ARCA_COMPATIBLE_TLS_CIPHERS, createArcaFetch, getDefaultArcaFetch } from "./http/fetch";
export type { CreateArcaFetchOptions } from "./http/fetch";

// WSAA ticket cache
export {
  computeCertificateFingerprint,
  createFileWsaaTicketCache,
  createInMemoryWsaaTicketCache,
} from "./wsaa/cache";
export type { CachedWsaaTicket, WsaaTicketCache, WsaaTicketCacheKey } from "./wsaa/cache";

// WSAA auth provider and building blocks
export { createWsaaAuthProvider } from "./wsaa/provider";
export type { CreateWsaaAuthProviderOptions } from "./wsaa/provider";
export { signCms } from "./wsaa/cms";
export type { PemInput, SignCmsOptions } from "./wsaa/cms";
export { createLoginTicketRequestXml } from "./wsaa/tra";
export type { LoginTicketRequestOptions } from "./wsaa/tra";
export { parseLoginTicketResponse } from "./wsaa/login-ticket";
export type { WsaaLoginTicket } from "./wsaa/login-ticket";

// Padrón (Constancia de Inscripción)
export { PADRON_WSAA_SERVICE, PadronClient, parsePersonaReturn } from "./padron";
export type { PadronClientOptions, PadronPersonaResult } from "./padron";

// Client
export { createArcaClient } from "./client";
export type { ArcaClient, CreateArcaClientOptions } from "./client";
export { WsfeClient } from "./wsfe/client";
export type { WsfeClientOptions } from "./wsfe/client";
export type * from "./wsfe/types.generated";

// Voucher emission (FECAESolicitar with reconciliation of unknown outcomes)
export {
  ArcaAmbiguousEmissionError,
  emitVoucher,
  findAuthorizedVoucher,
  isUnansweredEmission,
  lastAuthorizedVoucherNumber,
  toWsfeMessages,
} from "./wsfe/emission";
export { ArcaEmissionPendingError, underEmissionClaim } from "./wsfe/claim";
export type { ClaimedEmit, EmissionClaim, EmissionClaimMessages, EmissionClaimStore } from "./wsfe/claim";
export type {
  EmitVoucherOptions,
  EmitVoucherRequest,
  VoucherDetail,
  VoucherEmission,
  VoucherIdentity,
  WsfeMessage,
} from "./wsfe/emission";
