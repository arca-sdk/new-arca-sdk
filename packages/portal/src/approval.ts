import type { Browser } from "playwright-core";
import type { ConnectionRequest } from "./bridge.ts";

export interface Holder {
  cuit: string;
  name: string;
  alias: string;
  environment: ConnectionRequest["environment"];
}

export interface Approval {
  organization: string;
  padron: boolean;
}

// This local page has its own context, separate from both ARCA and the
// requesting app. Neither site can press the approval button or change its text.
export async function review(
  browser: Browser,
  origin: string,
  holder: Holder,
): Promise<Approval | null> {
  const page = await browser.newPage({ locale: "es-AR" });
  try {
    await page.setContent(`<!doctype html>
      <html lang="es-AR"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <title>Confirmar conexión · ARCA SDK</title>
      <style>
        *{box-sizing:border-box}body{background:#f5f6f8;color:#20242b;font:16px/1.45 system-ui;margin:0;padding:5vh 16px}
        main{max-width:510px;margin:auto;background:white;border:1px solid #ddd;border-radius:16px;padding:28px}
        h1{font-size:24px;margin:8px 0}p{margin:12px 0}small{color:#46556a}label{display:block;margin:16px 0}
        input[type=text]{display:block;border:1px solid #91969d;border-radius:6px;width:100%;padding:9px;margin-top:5px}
        button,input{font:inherit}button{border:0;border-radius:8px;padding:10px 14px;cursor:pointer}
        #approve{color:white;background:#143cbd}footer{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}
        strong{overflow-wrap:anywhere}
      </style></head><body><main>
        <small>ARCA SDK · Asistente local</small>
        <h1>Confirmá la conexión</h1>
        <strong id="target"></strong>
        <label>Nombre y apellido o razón social<input type="text" id="name" maxlength="64" required></label>
        <p>Se creará un certificado nuevo con el alias <strong id="alias"></strong> y se solicitará permiso para facturación electrónica (wsfe).</p>
        <label><input id="padron" type="checkbox"> Autorizar también la consulta al padrón para completar datos fiscales.</label>
        <p>El certificado y su clave privada se entregarán a <strong id="origin"></strong> para consultar tus puntos de venta. Guardá la configuración en la aplicación para conservarlos.</p>
        <small>No se emitirá ninguna factura. Cerrar la ventana después de confirmar no revierte cambios en ARCA.</small>
        <footer><button id="approve">Crear y autorizar</button><button id="cancel">Cancelar</button></footer>
      </main></body></html>`);
    await page.bringToFront();
    return await page.evaluate(
      ({ origin, holder }) => {
        const name = document.querySelector<HTMLInputElement>("#name")!;
        name.value = holder.name.slice(0, 64);
        const environment =
          holder.environment === "production" ? "Producción" : "Homologación (pruebas)";
        document.getElementById("target")!.textContent = environment + " · CUIT " + holder.cuit;
        document.getElementById("alias")!.textContent = holder.alias;
        document.getElementById("origin")!.textContent = origin;
        return new Promise<Approval | null>((resolve) => {
          document.getElementById("cancel")!.onclick = () => resolve(null);
          document.getElementById("approve")!.onclick = () => {
            name.value = name.value.trim();
            if (name.reportValidity())
              resolve({
                organization: name.value,
                padron: document.querySelector<HTMLInputElement>("#padron")!.checked,
              });
          };
        });
      },
      { origin, holder },
    );
  } finally {
    await page.close().catch(() => {});
  }
}
