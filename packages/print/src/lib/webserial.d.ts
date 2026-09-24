/**
 * Minimal Web Serial surface used by serial-printer.ts. TypeScript's dom lib
 * does not ship these types; this covers only what we call.
 */
interface SerialOptions {
  baudRate: number;
  flowControl?: "none" | "hardware";
}

interface SerialPort {
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: SerialOptions): Promise<void>;
  close(): Promise<void>;
  forget(): Promise<void>;
}

interface Serial {
  getPorts(): Promise<SerialPort[]>;
  requestPort(): Promise<SerialPort>;
}

interface Navigator {
  readonly serial?: Serial;
}
