import path from "node:path";
import { app, dialog, type BrowserWindow, type Session } from "electron";
import { isMacAddress, isPrivateIpv4 } from "./bridge.ts";
import { readJsonFile, writeJsonFile } from "./json-file.ts";
import {
  isSameSerialPort,
  isSameUsbDevice,
  serialPortLabel,
  usbDeviceLabel,
  type RememberedSerialPort,
  type RememberedUsbDevice,
} from "./device-identity.ts";
import { isApprovedLanPrinter, type LanPrinterRecord } from "./lan-record.ts";

interface Remembered {
  usb: RememberedUsbDevice | null;
  serial: RememberedSerialPort | null;
  /** The network printer the operator approved (see `approveLanPrinter`). */
  lan: LanPrinterRecord | null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseRemembered(value: unknown): Remembered {
  const saved = (typeof value === "object" && value !== null ? value : {}) as {
    usb?: Record<string, unknown> | null;
    serial?: Record<string, unknown> | null;
    lan?: Record<string, unknown> | null;
  };
  const usb = saved.usb;
  const serial = saved.serial;
  const lan = saved.lan;
  return {
    usb:
      usb && typeof usb.vendorId === "number" && typeof usb.productId === "number"
        ? {
            vendorId: usb.vendorId,
            productId: usb.productId,
            serialNumber: text(usb.serialNumber),
            label: text(usb.label) ?? "Impresora USB",
          }
        : null,
    serial:
      serial && typeof serial.portName === "string"
        ? {
            portName: serial.portName,
            vendorId: text(serial.vendorId),
            productId: text(serial.productId),
            serialNumber: text(serial.serialNumber),
            label: text(serial.label) ?? serial.portName,
          }
        : null,
    lan:
      lan && typeof lan.host === "string" && typeof lan.port === "number"
        ? {
            host: lan.host,
            port: lan.port,
            ...(isMacAddress(lan.mac) ? { mac: lan.mac } : {}),
            ...(typeof lan.currentHost === "string" && isPrivateIpv4(lan.currentHost)
              ? { currentHost: lan.currentHost }
              : {}),
          }
        : null,
  };
}

/**
 * WebUSB and Web Serial for the ticket printer (`@arca-sdk/print`). A browser
 * brings the device chooser and remembers the answer per site; Electron
 * brings neither, so without this `requestDevice()` and `requestPort()`
 * reject at once.
 *
 * Only what the operator picked is ever granted. Granting the whole origin
 * would make `getDevices()` / `getPorts()` list everything on the machine,
 * and the print code takes the first one it gets.
 */
export function setUpPrinterDevices(input: {
  session: Session;
  appOrigin: string;
  getWindow: () => BrowserWindow | null;
}): {
  /** Asks the operator before forgetting; bound to Ctrl+Shift+U. */
  forgetPrinter: () => Promise<void>;
  /** Forgets without asking: the operator already asked for it in the page. */
  forgetAll: () => void;
  approveLanPrinter: (host: string, port: number) => Promise<boolean>;
  /** The approved network printer, with what printing to it taught the shell. */
  lanPrinter: () => LanPrinterRecord | null;
  /**
   * Keeps what a print taught, provided `startedFrom` is still the record
   * (a printer forgotten and approved again meanwhile is not to inherit the
   * old one's MAC).
   */
  rememberLanPrinter: (record: LanPrinterRecord, startedFrom: LanPrinterRecord | null) => void;
} {
  const file = path.join(app.getPath("userData"), "printer-devices.json");
  let remembered = parseRemembered(readJsonFile(file));
  const save = () => writeJsonFile(file, remembered);

  input.session.setDevicePermissionHandler((details) => {
    if (details.origin !== input.appOrigin) return false;
    if (details.deviceType === "usb") {
      return isSameUsbDevice(remembered.usb, details.device as Electron.USBDevice);
    }
    if (details.deviceType === "serial") {
      return isSameSerialPort(remembered.serial, details.device as Electron.SerialPort);
    }
    return false;
  });

  /** A native chooser: one button per option, plus cancel. */
  async function choose(
    window: BrowserWindow,
    message: string,
    labels: string[],
  ): Promise<number | null> {
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message,
      detail:
        "La aplicación la recuerda para las próximas impresiones. " +
        "Para cambiarla más adelante: Ctrl+Shift+U.",
      buttons: [...labels, "Cancelar"],
      cancelId: labels.length,
      defaultId: labels.length,
    });
    return response < labels.length ? response : null;
  }

  function nothingFound(window: BrowserWindow, message: string, detail: string) {
    void dialog.showMessageBox(window, { type: "warning", message, detail });
  }

  input.session.on("select-usb-device", (event, details, callback) => {
    event.preventDefault();
    const window = input.getWindow();
    if (!window || details.frame?.origin !== input.appOrigin) {
      callback();
      return;
    }
    const devices = details.deviceList;
    if (devices.length === 0) {
      nothingFound(
        window,
        "No se encontró ninguna impresora USB",
        "Conectá la impresora, encendela y volvé a imprimir.",
      );
      callback();
      return;
    }
    const labels = devices.map(usbDeviceLabel);
    void choose(window, "Elegí la impresora de tickets", labels).then((index) => {
      const device = index === null ? undefined : devices[index];
      if (!device || index === null) {
        callback();
        return;
      }
      remembered.usb = {
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: device.serialNumber || undefined,
        label: labels[index] ?? "Impresora USB",
      };
      save();
      callback(device.deviceId);
    });
  });

  input.session.on("select-serial-port", (event, ports, contents, callback) => {
    event.preventDefault();
    const window = input.getWindow();
    if (!window || new URL(contents.getURL()).origin !== input.appOrigin) {
      callback("");
      return;
    }
    if (ports.length === 0) {
      nothingFound(
        window,
        "No se encontró ningún puerto serie",
        "Conectá el adaptador o la impresora y volvé a imprimir.",
      );
      callback("");
      return;
    }
    const labels = ports.map(serialPortLabel);
    void choose(window, "Elegí el puerto serie de la impresora", labels).then((index) => {
      const port = index === null ? undefined : ports[index];
      if (!port || index === null) {
        callback("");
        return;
      }
      remembered.serial = {
        portName: port.portName,
        vendorId: port.vendorId || undefined,
        productId: port.productId || undefined,
        serialNumber: port.serialNumber || undefined,
        label: labels[index] ?? port.portName,
      };
      save();
      callback(port.portId);
    });
  });

  function forgetAll() {
    remembered = { usb: null, serial: null, lan: null };
    save();
  }

  /** One question per printer, however many tickets arrive meanwhile. */
  const asking = new Map<string, Promise<boolean>>();

  function approveLanPrinter(host: string, port: number): Promise<boolean> {
    if (isApprovedLanPrinter(remembered.lan, host, port)) return Promise.resolve(true);
    const window = input.getWindow();
    if (!window) return Promise.resolve(false);
    const key = `${host}:${port}`;
    let answer = asking.get(key);
    if (!answer) {
      answer = dialog
        .showMessageBox(window, {
          type: "question",
          message: `¿Imprimir en la impresora de red ${key}?`,
          detail:
            "Aceptá solo si es la dirección de tu impresora de tickets. " +
            "La aplicación la recuerda y no vuelve a preguntar.",
          buttons: ["Permitir", "Cancelar"],
          cancelId: 1,
          defaultId: 1,
        })
        .then(({ response }) => {
          if (response !== 0) return false;
          // Another address is another printer until proven otherwise: what
          // the old one's MAC was is no longer of use.
          remembered.lan = { host, port };
          save();
          return true;
        })
        .finally(() => asking.delete(key));
      asking.set(key, answer);
    }
    return answer;
  }

  async function forgetPrinter() {
    const window = input.getWindow();
    if (!window) return;
    const current = [
      remembered.usb?.label,
      remembered.serial?.label,
      remembered.lan && `${remembered.lan.host}:${remembered.lan.port}`,
    ].filter(Boolean);
    if (current.length === 0) {
      await dialog.showMessageBox(window, {
        type: "info",
        message: "No hay ninguna impresora elegida",
        detail: "La aplicación pregunta cuál usar en la próxima impresión.",
      });
      return;
    }
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message: "¿Cambiar la impresora de tickets?",
      detail: `Ahora se usa ${current.join(" y ")}. La aplicación vuelve a preguntar cuál usar en la próxima impresión.`,
      buttons: ["Cambiar", "Cancelar"],
      cancelId: 1,
      defaultId: 1,
    });
    if (response !== 0) return;
    forgetAll();
    // Electron also keeps the grant of a chooser answer until it quits, and
    // only the page can give that one back.
    await window.webContents
      .executeJavaScript(
        `Promise.all([
          navigator.usb?.getDevices().then((all) => Promise.all(all.map((one) => one.forget()))),
          navigator.serial?.getPorts().then((all) => Promise.all(all.map((one) => one.forget()))),
        ])`,
      )
      .catch(() => {});
  }

  return {
    forgetPrinter,
    forgetAll,
    approveLanPrinter,
    lanPrinter: () => remembered.lan,
    rememberLanPrinter: (record, startedFrom) => {
      // Every change replaces the object, so identity is the generation.
      if (remembered.lan !== startedFrom) return;
      if (!isApprovedLanPrinter(remembered.lan, record.host, record.port)) return;
      remembered.lan = record;
      save();
    },
  };
}
