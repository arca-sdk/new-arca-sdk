import { escapeXmlText } from "../xml";

export interface LoginTicketRequestOptions {
  service: string;
  /** Injectable clock for tests. */
  now?: Date;
}

const GENERATION_TIME_OFFSET_MS = 10 * 60 * 1000;
const TICKET_TIME_TO_LIVE_MS = 12 * 60 * 60 * 1000;

/**
 * Builds the WSAA TRA (loginTicketRequest) XML.
 * generationTime = now - 10 minutes, expirationTime = now + 12 hours,
 * uniqueId = epoch seconds of `now`.
 */
export function createLoginTicketRequestXml(options: LoginTicketRequestOptions): string {
  const now = options.now ?? new Date();
  const uniqueId = Math.floor(now.getTime() / 1000);
  const generationTime = new Date(now.getTime() - GENERATION_TIME_OFFSET_MS);
  const expirationTime = new Date(now.getTime() + TICKET_TIME_TO_LIVE_MS);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<loginTicketRequest version="1.0">',
    "  <header>",
    `    <uniqueId>${uniqueId}</uniqueId>`,
    `    <generationTime>${generationTime.toISOString()}</generationTime>`,
    `    <expirationTime>${expirationTime.toISOString()}</expirationTime>`,
    "  </header>",
    `  <service>${escapeXmlText(options.service)}</service>`,
    "</loginTicketRequest>",
  ].join("\n");
}
