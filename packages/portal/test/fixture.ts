import forge from "node-forge";
import type { BrowserContext } from "playwright-core";

export const cuit = "20123456786";
export const portal = "https://portalcf.cloud.afip.gob.ar/portal/app/";
export const admin = "https://serviciosweb.afip.gob.ar/ClaveFiscal/AdminRel/";
export const wsass = "https://wsass-homo.afip.gob.ar/wsass/portal/";

function issue(csrPem: string, wrongKey = false) {
  const csr = forge.pki.certificationRequestFromPem(csrPem);
  if (!csr.verify() || !/^arca[a-f0-9]{12}$/.test(csr.subject.getField("CN").value))
    throw new Error("Invalid CSR");
  const ca = forge.pki.rsa.generateKeyPair({ bits: 2048 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = wrongKey ? ca.publicKey : csr.publicKey!;
  cert.validity.notAfter = new Date(Date.now() + 86400_000);
  cert.setSubject([{ name: "serialNumber", value: "CUIT " + cuit }]);
  cert.setIssuer([{ name: "commonName", value: "Local fixture" }]);
  cert.sign(ca.privateKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

// All navigations, POSTs and downloads terminate here, even for unknown URLs.
// The labels, frame names and controls follow the two real ARCA services.
export async function fixture(
  context: BrowserContext,
  fault?:
    | "wrong-key"
    | "wrong-grant"
    | "missing-account"
    | "other-account"
    | "ambiguous-account"
    | "wsass-name"
    | "missing-cert"
    | "missing-service"
    | "unconfirmed"
    | "wrong-receipt-cuit"
    | "wrong-receipt-service",
  login?: "accept" | "refuse" | "foreign-action",
) {
  const state = { issued: 0, grants: [] as string[], sentPrivateKey: false };
  let alias = "";
  let pem = "";
  let service = "";
  const label =
    '<span id="tblDetalleRelacion_lblRepresentado"><b>Comercio [20-12345678-6]</b></span>';
  const image = (id: string, name: string) =>
    `<input type="image" id="${id}" src="/images/${name}.gif">`;
  const add = image("cmdIngresar", "agregarAlias");
  const confirm = image("cmdConfirmar", "confirmar");
  const serviceLabel = () =>
    `<span id="lblServicio">${service === "wsfe" ? "Facturación Electrónica" : "Consulta de constancia de inscripción"} (Nivel 3)</span>`;
  const receipt = () => {
    const name =
      service === "wsfe" && fault !== "wrong-receipt-service"
        ? "Facturación Electrónica"
        : "Consulta de constancia de inscripción";
    const id = fault === "wrong-receipt-cuit" ? "30-22222222-9" : "20-12345678-6";
    return `<p>F. 3283/E</p><p>CUIT ${id}</p><p>Tipo de Autorizacion: ${name}</p>`;
  };
  const grantHolder = `<span id="lblRepresentado">${cuit}</span>`;
  const selected = `<select disabled id="cboRepresentado"><option value="${cuit}">Comercio</option></select>`;
  // Reproduce the live WSASS iframe. The click completes while the original
  // form and its empty result are still visible, before the POST starts.
  const postback = 'onsubmit="event.preventDefault(); setTimeout(() => this.submit(), 150)"';
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const html = (body: string) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<!doctype html><meta charset="utf-8">' + body,
      });
    if (req.resourceType() === "image") return route.fulfill({ status: 204 });
    const body = req.postData() ?? "";
    const data = new URLSearchParams(body);
    state.sentPrivateKey ||=
      body.includes("PRIVATE KEY") ||
      [...data.values()].some((value) => value.includes("PRIVATE KEY"));
    if (url.host === "auth.afip.gob.ar" && login) {
      if (req.method() === "GET") {
        return html(`<form id="F1" method="post">
          <input name="F1:username" type="number">
          <input type="submit" name="F1:btnSiguiente" value="Siguiente"></form>`);
      }
      if (data.has("F1:username")) {
        const action = login === "foreign-action" ? 'action="https://example.invalid/"' : "";
        return html(`<form id="F1" method="post" ${action}>
          <input name="F1:password" type="password">
          <input type="submit" name="F1:btnIngresar" value="Ingresar"></form>`);
      }
      if (login === "refuse" || !data.get("F1:password")) {
        return html("<p>Verificación adicional</p>");
      }
    }
    if (url.host === "auth.afip.gob.ar")
      return html(`<script>location.replace('${portal}')</script>`);
    if (req.url() === portal) {
      const number = fault === "other-account" ? "30-22222222-9" : "20-12345678-6";
      const identity = `<strong class="text-primary">García   Ana</strong>
        <span class="numeroCuit">[ ${number} ]</span>`;
      return html(`<input id="buscadorInput"><div id="usernav">
        ${fault === "missing-account" ? "" : identity}
        ${fault === "ambiguous-account" ? identity : ""}
      </div>`);
    }
    if (req.url() === portal + "mis-servicios")
      return html(`
      <a class="panel" href="${admin}verCertificado.aspx"><h3>ADMINISTRACIÓN DE CERTIFICADOS DIGITALES</h3></a>
      <a class="panel" target="_blank" href="${admin}main.aspx"><h3>ADMINISTRADOR DE RELACIONES DE CLAVE FISCAL</h3></a>
      <a class="panel" target="_blank" href="${wsass}main.aspx"><h3>WSASS - AUTOGESTIÓN CERTIFICADOS HOMOLOGACIÓN</h3></a>`);
    if (req.url() === wsass + "main.aspx")
      return html(`<span id="lb_user">${fault === "wsass-name" ? "Comercio" : "Usuario:"} [${cuit}]</span>
      <a target="mainIframe" href="Autoservicio/crearcomputador.aspx">Nuevo Certificado</a>
      <a target="mainIframe" href="Autoservicio/crearautorizacion.aspx">Crear autorización a servicio</a>
      <a target="mainIframe" href="Autoservicio/autorizacionesdecuit.aspx">Autorizaciones</a>
      <iframe id="mainIframe" name="mainIframe"></iframe>`);
    if (url.pathname.endsWith("crearcomputador.aspx")) {
      if (req.method() === "POST") {
        state.issued++;
        alias = data.get("alias")!;
        pem = issue(data.get("csr")!, fault === "wrong-key");
        return html(`<textarea id="txtResultado">${pem}</textarea>`);
      }
      return html(`<form method="post" ${postback}><span id="lblCuit">${cuit}</span>
        <input id="txtAliasComputador" name="alias"><textarea id="txtCSR" name="csr"></textarea>
        <input type="submit" value="Crear DN y obtener certificado"><textarea id="txtResultado"></textarea></form>`);
    }
    if (url.pathname.endsWith("crearautorizacion.aspx")) {
      if (req.method() === "POST") {
        state.grants.push(data.get("service")!);
        return html("<textarea id='txtResultado'>OK</textarea>");
      }
      return html(`<form method="post" ${postback}><span id="lblCuitAutorizante">${cuit}</span>
        <select id="cboAlias"><option value="${alias}">SERIALNUMBER=CUIT ${cuit}, CN=${alias}</option></select>
        <input id="txtCuitRepresentado"><select id="cboServicios" name="service"><option value="wsfe">wsfe</option>
        <option value="ws_sr_constancia_inscripcion">Padrón</option></select><input type="submit" value="Crear autorización de acceso"><textarea id="txtResultado"></textarea></form>`);
    }
    if (url.pathname.endsWith("autorizacionesdecuit.aspx"))
      return html(`<table id="gvAutorizaciones">
      ${state.grants.map((s) => `<tr><td>Ver</td><td>${cuit}</td><td>${alias}</td><td>${cuit}</td><td>${s}</td></tr>`).join("")}</table>`);
    switch (url.pathname.split("/").pop()) {
      case "verCertificado.aspx":
        return html(`${label}<form action="agregarCertificado.aspx">${add}</form>
        <table><tr><td><table><tr><th>unrelated</th><th><a href="wrong">Ver</a></th></tr>
        <tr><th>${alias}</th><th><a href="detalleCertificado.aspx">Ver</a></th></tr></table></td></tr></table>`);
      case "agregarCertificado.aspx": {
        if (req.method() === "POST") {
          state.issued++;
          alias = body.match(/arca[a-f0-9]{12}/)?.[0] ?? "";
          const csr = body.match(
            /-----BEGIN CERTIFICATE REQUEST-----[\s\S]+?-----END CERTIFICATE REQUEST-----/,
          )?.[0];
          pem = issue(csr!, fault === "wrong-key");
          return html('<script>location.replace("verCertificado.aspx")</script>');
        }
        return html(`<form method="post" enctype="multipart/form-data"><span id="lblCuit">20-12345678-6</span>
          <input name="alias" id="txtAliasCertificado"><input type="file" name="archivo" id="archivo">${add}</form>`);
      }
      case "detalleCertificado.aspx":
        return html(`${label}<table><tr><th>Alias</th><td>${alias}</td></tr></table>
        <form action="download"><input type="image" alt="Descargar" src="/images/download.gif"></form>`);
      case "download":
        return route.fulfill({
          body: fault === "missing-cert" ? "not a certificate" : pem,
          headers: { "Content-Disposition": 'attachment; filename="test.crt"' },
        });
      case "main.aspx":
        return html(
          `<form action="relationAdd.aspx">${image("cmdNuevaRelacion", "nuevaRelacion")}</form>`,
        );
      // The live portal redirects the grant page and opens the receipt in
      // a child window. Also cover the inline variant on the second grant.
      case "goMain.aspx":
        state.grants.push(service);
        if (fault === "unconfirmed") return html("<p>Error</p>");
        return html('<script>window.open("formularioF3283E.aspx")</script>');
      case "formularioF3283E.aspx":
        return html(receipt());
      case "relationAdd.aspx": {
        if (url.searchParams.has("grant")) {
          state.grants.push(service);
          return html(receipt());
        }
        if (url.searchParams.has("selected"))
          return html(`${selected}${serviceLabel()}
          <span id="lblRepresentante">${fault === "wrong-grant" ? "other" : alias}</span>
          <form method="post" action="${state.grants.length ? "relationAdd.aspx?grant" : "goMain.aspx"}">${confirm}</form>`);
        service = url.searchParams.get("service") ?? "";
        const picker = state.grants.length ? "serviceSearch2" : "serviceSearch";
        return html(`${selected}${service ? serviceLabel() : ""}<form action="${service ? "userSearch" : picker}.aspx">
          ${image(service ? "cmdBuscarUsuario" : "cmdBuscarServicio", "buscar")}</form>`);
      }
      case "serviceSearch.aspx":
      case "serviceSearch2.aspx":
        return html(`${grantHolder}<div id="arbol"><table>
        <tr><td onclick="document.getElementById('ctrl.afip').hidden=false">ARCA</td></tr>
        <tr><td id="ctrl.afip" hidden><table>
        <tr><td onclick="document.getElementById('ctrl.org.afip.grp.webservices').hidden=false">WebServices</td></tr>
        <tr><td id="ctrl.org.afip.grp.webservices" hidden>
        ${(fault === "missing-service" ? ["wsfex"] : ["wsfe", "ws_sr_constancia_inscripcion"]).map((s) => `<a href="javascript:setService('ws://${s}')">${s}</a>`).join("")}
        </td></tr></table></td></tr></table></div>
        <script>function setService(id){location.href="relationAdd.aspx?service="+id.slice(5)}</script>`);
      case "userSearch.aspx":
        return html(`${grantHolder}${serviceLabel()}
        <form action="relationAdd.aspx"><input type="hidden" name="selected" value="1">
        <select id="cboComputadoresAdministrados" onchange="document.querySelector('#cmdConfirmar').hidden=false">
        <option>otro</option><option value="opaque">${alias}</option></select>
        <input id="txtRepresentante">${confirm.replace("<input", "<input hidden")}</form>`);
      default:
        return route.abort();
    }
  });
  return state;
}
