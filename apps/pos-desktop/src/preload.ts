import { contextBridge, ipcRenderer } from "electron";
import type { PortalBridge } from "@arca-sdk/portal/bridge";
import "@arca-sdk/desktop/preload";

const connect: PortalBridge = (request) => ipcRenderer.invoke("pos:connect-arca", request);
contextBridge.exposeInMainWorld("arcaConnect", connect);
