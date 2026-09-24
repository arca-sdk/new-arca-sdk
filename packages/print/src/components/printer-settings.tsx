import { useEffect, useState } from "react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@arca-sdk/ui/components/field";
import { Input } from "@arca-sdk/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@arca-sdk/ui/components/select";
import { isValidPort, type LanPrinterCandidate } from "@arca-sdk/desktop/bridge";
import { EscPosBuilder } from "../lib/escpos";
import {
  findLanPrinters,
  identifyLanPrinter,
  isLanPrintingSupported,
  isLanSearchSupported,
} from "../lib/lan-printer";
import {
  BAUD_RATES,
  lanConfigError,
  loadPrinterConfig,
  parsePrinterConfig,
  savePrinterConfig,
  type PrinterConfig,
  type PrinterTransport,
} from "../lib/printer-config";
import { isWebSerialSupported } from "../lib/serial-printer";
import { forgetPrinters, printRaw } from "../lib/thermal-printer";
import { isWebUsbSupported } from "../lib/usb-printer";

const TRANSPORT_LABELS: Record<PrinterTransport, string> = {
  usb: "USB",
  serial: "Puerto serie (RS-232 o adaptador USB)",
  lan: "Red (Ethernet o Wi-Fi)",
};

const baudRateItems = BAUD_RATES.map((rate) => ({
  label: `${rate} baudios`,
  value: String(rate),
}));

const flowControlItems = [
  { label: "Sin control de flujo", value: "none" },
  { label: "Por hardware (RTS/CTS)", value: "hardware" },
];

function testTicket(config: PrinterConfig): Uint8Array {
  return new EscPosBuilder()
    .init()
    .align(1)
    .bold(true)
    .line("Prueba de impresion")
    .bold(false)
    .line(TRANSPORT_LABELS[config.transport])
    .line(new Date().toLocaleString("es-AR"))
    .feed(3)
    .cut()
    .build();
}

type TestState =
  | { status: "idle" | "printing" | "done" }
  | { status: "error"; message: string };

type SearchState =
  | { status: "idle" | "searching" }
  | { status: "done"; found: LanPrinterCandidate[] }
  | { status: "error"; message: string };

type IdentifyState =
  | { status: "idle" }
  | { status: "printing"; host: string }
  | { status: "error"; message: string };

/**
 * How this computer reaches its ticket printer: USB, a serial port, or the
 * network. Kept per computer (localStorage), and used by every
 * `PrintTicketButton` from then on. A connection this browser cannot do is
 * listed with the reason instead of hidden, so the operator learns that the
 * desktop app exists the moment they look for "red".
 */
export function PrinterSettingsCard() {
  // Read after mount: the server render knows neither the stored config nor
  // what this browser supports.
  const [config, setConfig] = useState<PrinterConfig | null>(null);
  const [supported, setSupported] = useState<Record<PrinterTransport, boolean>>({
    usb: true,
    serial: true,
    lan: true,
  });
  const [test, setTest] = useState<TestState>({ status: "idle" });
  // The port as typed: an empty or half-written field is not a port yet, and
  // must not be replaced by the default while the operator is still typing.
  const [portText, setPortText] = useState("");
  const [searchSupported, setSearchSupported] = useState(false);
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  const [identify, setIdentify] = useState<IdentifyState>({ status: "idle" });

  useEffect(() => {
    const stored = loadPrinterConfig();
    setConfig(stored);
    setPortText(String(stored.lan.port));
    setSupported({
      usb: isWebUsbSupported(),
      serial: isWebSerialSupported(),
      lan: isLanPrintingSupported(),
    });
    setSearchSupported(isLanSearchSupported());
  }, []);

  if (!config) return null;

  function update(next: PrinterConfig) {
    const parsed = parsePrinterConfig(next);
    // The host is kept as typed so a half-written IP is not rewritten under
    // the cursor; the rest is already one of the offered values.
    const stored = { ...parsed, lan: { ...parsed.lan, host: next.lan.host } };
    setConfig(stored);
    savePrinterConfig(stored);
    setTest({ status: "idle" });
  }

  const transportItems = (Object.keys(TRANSPORT_LABELS) as PrinterTransport[]).map(
    (transport) => ({ label: TRANSPORT_LABELS[transport], value: transport }),
  );
  // The draft port counts too: with "91000" in the field, the stored port is
  // still the previous one, and a test must not quietly print to that.
  const lanError =
    config.transport !== "lan"
      ? null
      : !isValidPort(Number(portText))
        ? "El puerto tiene que estar entre 1 y 65535."
        : lanConfigError(config.lan);
  const unsupported = !supported[config.transport];

  async function printTest(current: PrinterConfig) {
    setTest({ status: "printing" });
    try {
      await printRaw(testTicket(current), current);
      setTest({ status: "done" });
      // The shell may have found the printer at another address and moved
      // the stored config there; show that rather than the stale one.
      const stored = loadPrinterConfig();
      if (stored.lan.host !== current.lan.host) setConfig(stored);
    } catch (error) {
      setTest({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function searchLan(port: number) {
    setSearch({ status: "searching" });
    setIdentify({ status: "idle" });
    try {
      setSearch({ status: "done", found: await findLanPrinters(port) });
    } catch (error) {
      setSearch({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function identifyLan(candidate: LanPrinterCandidate) {
    setIdentify({ status: "printing", host: candidate.host });
    try {
      await identifyLanPrinter(candidate.host, candidate.port);
      setIdentify({ status: "idle" });
    } catch (error) {
      setIdentify({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function useLanPrinter(current: PrinterConfig, candidate: LanPrinterCandidate) {
    setPortText(String(candidate.port));
    update({
      ...current,
      lan: {
        host: candidate.host,
        port: candidate.port,
        ...(candidate.mac ? { mac: candidate.mac } : {}),
        ...(candidate.name ? { name: candidate.name } : {}),
      },
    });
  }

  async function changeDevice() {
    await forgetPrinters().catch(() => {});
    setTest({ status: "idle" });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Impresora de tickets</CardTitle>
        <CardDescription>
          Cómo se conecta la impresora a esta computadora. Se guarda en este
          equipo: cada caja tiene la suya.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="printer-transport">Conexión</FieldLabel>
            <Select
              items={transportItems}
              value={config.transport}
              onValueChange={(value) =>
                update({ ...config, transport: (value ?? "usb") as PrinterTransport })
              }
            >
              <SelectTrigger id="printer-transport" className="w-full sm:w-96">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {transportItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {unsupported ? (
              <FieldDescription className="text-destructive">
                {config.transport === "lan"
                  ? "Un navegador no puede conectarse a una impresora de red: para esta conexión hace falta la aplicación de escritorio."
                  : "Este navegador no soporta esta conexión. Usá Chrome o Edge, o la aplicación de escritorio."}
              </FieldDescription>
            ) : null}
          </Field>

          {config.transport === "serial" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="printer-baud-rate">Velocidad</FieldLabel>
                <Select
                  items={baudRateItems}
                  value={String(config.serial.baudRate)}
                  onValueChange={(value) =>
                    update({
                      ...config,
                      serial: {
                        ...config.serial,
                        baudRate: Number(value) as PrinterConfig["serial"]["baudRate"],
                      },
                    })
                  }
                >
                  <SelectTrigger id="printer-baud-rate">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {baudRateItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>
                  La que indica el autotest de la impresora (se imprime al
                  encenderla con el botón de avance apretado).
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="printer-flow-control">Control de flujo</FieldLabel>
                <Select
                  items={flowControlItems}
                  value={config.serial.flowControl}
                  onValueChange={(value) =>
                    update({
                      ...config,
                      serial: {
                        ...config.serial,
                        flowControl: value === "hardware" ? "hardware" : "none",
                      },
                    })
                  }
                >
                  <SelectTrigger id="printer-flow-control">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {flowControlItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>
                  Si los tickets largos salen cortados o con basura, probá
                  por hardware.
                </FieldDescription>
              </Field>
            </div>
          ) : null}

          {config.transport === "lan" ? (
            <>
              <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
                <Field>
                  <FieldLabel htmlFor="printer-host">IP de la impresora</FieldLabel>
                  <Input
                    id="printer-host"
                    inputMode="decimal"
                    placeholder="192.168.0.50"
                    value={config.lan.host}
                    onChange={(event) =>
                      // Typed by hand, so whatever a search said about the
                      // printer at the previous address no longer applies.
                      update({
                        ...config,
                        lan: { host: event.target.value.trim(), port: config.lan.port },
                      })
                    }
                  />
                  <FieldDescription>
                    {config.lan.mac || config.lan.name ? (
                      <>
                        {config.lan.name ? `${config.lan.name}, ` : "Impresora "}
                        {config.lan.mac ? `MAC ${config.lan.mac}. ` : ""}
                        Si el router le cambia la IP, la aplicación de escritorio la
                        vuelve a encontrar sola.
                      </>
                    ) : searchSupported ? (
                      "Figura en el autotest de la impresora, o buscala acá abajo. " +
                      "Desde la primera impresión la aplicación reconoce la impresora " +
                      "por su dirección física (MAC), así que no hace falta que la IP sea fija."
                    ) : unsupported ? (
                      "Figura en el autotest de la impresora."
                    ) : (
                      "Figura en el autotest de la impresora. Con esta versión de la " +
                      "aplicación de escritorio tiene que ser fija: si el router se la " +
                      "cambia, la caja deja de imprimir."
                    )}
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="printer-port">Puerto</FieldLabel>
                  <Input
                    id="printer-port"
                    inputMode="numeric"
                    value={portText}
                    onChange={(event) => {
                      const typed = event.target.value.replace(/\D/g, "");
                      setPortText(typed);
                      const port = Number(typed);
                      if (isValidPort(port)) {
                        update({ ...config, lan: { ...config.lan, port } });
                      }
                    }}
                    onBlur={() => setPortText(String(config.lan.port))}
                  />
                </Field>
              </div>

              {searchSupported ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void searchLan(config.lan.port)}
                      disabled={
                        search.status === "searching" || !isValidPort(Number(portText))
                      }
                    >
                      {search.status === "searching"
                        ? "Buscando…"
                        : "Buscar impresoras en la red"}
                    </Button>
                    {search.status === "done" && search.found.length > 0 ? (
                      <p className="text-sm text-muted-foreground">
                        «Identificar» imprime un ticket que dice de qué impresora salió.
                      </p>
                    ) : null}
                  </div>
                  {search.status === "done" && search.found.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No se encontró ninguna impresora escuchando en el puerto{" "}
                      {config.lan.port}. Revisá que esté encendida y conectada a la
                      misma red que esta computadora.
                    </p>
                  ) : null}
                  {search.status === "error" ? (
                    <p className="text-sm text-destructive">{search.message}</p>
                  ) : null}
                  {search.status === "done" && search.found.length > 0 ? (
                    <ul className="flex flex-col gap-2">
                      {search.found.map((candidate) => {
                        const chosen =
                          candidate.host === config.lan.host &&
                          candidate.port === config.lan.port;
                        const identifying =
                          identify.status === "printing" &&
                          identify.host === candidate.host;
                        return (
                          <li
                            key={`${candidate.host}:${candidate.port}`}
                            className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2"
                          >
                            <div className="min-w-0 flex-1 text-sm">
                              <span className="font-medium">
                                {candidate.name ?? "Impresora"}
                              </span>{" "}
                              <span className="text-muted-foreground">
                                {candidate.host}
                                {candidate.mac ? ` · MAC ${candidate.mac}` : ""}
                              </span>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void identifyLan(candidate)}
                              disabled={identify.status === "printing"}
                            >
                              {identifying ? "Imprimiendo…" : "Identificar"}
                            </Button>
                            <Button
                              type="button"
                              variant={chosen ? "secondary" : "outline"}
                              size="sm"
                              onClick={() => useLanPrinter(config, candidate)}
                              disabled={chosen}
                            >
                              {chosen ? "Elegida" : "Usar esta"}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {identify.status === "error" ? (
                    <p className="text-sm text-destructive">{identify.message}</p>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void printTest(config)}
              disabled={
                test.status === "printing" || unsupported || lanError !== null
              }
            >
              {test.status === "printing" ? "Imprimiendo…" : "Imprimir una prueba"}
            </Button>
            {config.transport !== "lan" ? (
              <Button type="button" variant="ghost" onClick={() => void changeDevice()}>
                Elegir otra impresora
              </Button>
            ) : null}
            {test.status === "done" ? (
              <p className="text-sm text-muted-foreground">Enviado a la impresora.</p>
            ) : null}
          </div>
          {test.status === "error" ? (
            <p className="text-sm text-destructive">{test.message}</p>
          ) : lanError && (config.lan.host !== "" || !isValidPort(Number(portText))) ? (
            <p className="text-sm text-destructive">{lanError}</p>
          ) : null}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
