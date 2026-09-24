/**
 * What the shell keeps about the operator's network printer, and the rules
 * for it. Pure, so it can be tested without Electron; `printer-devices.ts`
 * stores it and `tcp-print.ts` acts on it.
 *
 * The page names the printer by address, and the operator approved that
 * address. The address is the router's to change, though, so after the
 * first print the shell also keeps the printer's hardware address (MAC),
 * which is the printer's own. When the approved address stops answering,
 * or answers with another MAC, the shell looks for the MAC on the network
 * and prints there: the same printer, wherever it moved to.
 */
export interface LanPrinterRecord {
  /** The address the page uses and the operator approved. */
  host: string;
  port: number;
  /** Learned from the neighbour table after a print; the printer's identity. */
  mac?: string;
  /**
   * Where the MAC was last found when that differs from `host`: the page
   * may still be sending jobs to the old address (until it hears back, or
   * forever if it is an older page), and they go here instead.
   */
  currentHost?: string;
}

/** Whether a job for `host:port` is for the printer the operator approved. */
export function isApprovedLanPrinter(
  record: LanPrinterRecord | null,
  host: string,
  port: number,
): boolean {
  return (
    record !== null &&
    record.port === port &&
    (record.host === host || record.currentHost === host)
  );
}

/** The address to actually connect to for an approved job. */
export function lanPrinterTarget(record: LanPrinterRecord, host: string): string {
  return host === record.host && record.currentHost ? record.currentHost : host;
}

/**
 * The record after a job for `host` printed at `usedHost`, with the MAC
 * seen there (if the neighbour table had one). Once the page itself sends
 * to where the printer moved, that becomes the address of record.
 */
export function afterLanPrint(
  record: LanPrinterRecord,
  input: { host: string; usedHost: string; mac?: string },
): LanPrinterRecord {
  const mac = record.mac ?? input.mac;
  if (input.host === record.currentHost && input.usedHost === input.host) {
    return { host: input.host, port: record.port, mac };
  }
  if (input.usedHost === record.host) return { host: record.host, port: record.port, mac };
  return { host: record.host, port: record.port, mac, currentHost: input.usedHost };
}
