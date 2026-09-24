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
import { isValidPort } from "@arca-sdk/desktop/bridge";
import { EscPosBuilder } from "../lib/escpos";
import { isLanPrintingSupported } from "../lib/lan-printer";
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

  useEffect(() => {
    const stored = loadPrinterConfig();
    setConfig(stored);
    setPortText(String(stored.lan.port));
    setSupported({
      usb: isWebUsbSupported(),
      serial: isWebSerialSupported(),
      lan: isLanPrintingSupported(),
    });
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
    } catch (error) {
      setTest({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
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
            <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
              <Field>
                <FieldLabel htmlFor="printer-host">IP de la impresora</FieldLabel>
                <Input
                  id="printer-host"
                  inputMode="decimal"
                  placeholder="192.168.0.50"
                  value={config.lan.host}
                  onChange={(event) =>
                    update({
                      ...config,
                      lan: { ...config.lan, host: event.target.value.trim() },
                    })
                  }
                />
                <FieldDescription>
                  Tiene que ser fija: si el router se la cambia, la caja deja
                  de imprimir. Figura en el autotest de la impresora.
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
