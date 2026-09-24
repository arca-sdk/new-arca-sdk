import { contextBridge, ipcRenderer } from "electron";
import {
  DESKTOP_BRIDGE_KEY,
  FIND_LAN_PRINTERS_CHANNEL,
  FORGET_PRINTERS_CHANNEL,
  IDENTIFY_LAN_PRINTER_CHANNEL,
  PRINT_TCP_CHANNEL,
  type DesktopBridge,
} from "./bridge.ts";

// Runs in every page the window shows, a sign-in hop to another site
// included, so it holds no logic: the main process decides who may print.
const bridge: DesktopBridge = {
  printTcp: (job) =>
    ipcRenderer.invoke(PRINT_TCP_CHANNEL, {
      host: job.host,
      port: job.port,
      mac: job.mac,
      data: job.data,
    }),
  forgetPrinters: () => ipcRenderer.invoke(FORGET_PRINTERS_CHANNEL),
  findLanPrinters: (port) => ipcRenderer.invoke(FIND_LAN_PRINTERS_CHANNEL, port),
  identifyLanPrinter: (host, port) =>
    ipcRenderer.invoke(IDENTIFY_LAN_PRINTER_CHANNEL, host, port),
};

contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_KEY, bridge);
