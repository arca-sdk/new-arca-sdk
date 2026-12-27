import { readFileSync } from "node:fs";
import { SUBSCRIPTION_PRICE_ARS, TRIAL_DAYS } from "@arca-sdk/pos-plan";
import { defineConfig, loadEnv } from "vite";

function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "LANDING_");
  const name = env.LANDING_NAME?.trim();
  const email = env.LANDING_EMAIL?.trim();
  const cuit = env.LANDING_CUIT?.replaceAll("-", "").trim();
  const configured = name && /^\d{11}$/.test(cuit) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? "");
  if (!configured && process.env.VERCEL_ENV === "production") {
    throw new Error("Configurá LANDING_NAME, LANDING_CUIT y LANDING_EMAIL antes de publicar sur.uno.");
  }

  const contactEmail = configured ? email : "demo@example.com";
  const fields = {
    name: configured ? name : "Comercio de ejemplo",
    cuit: configured ? cuit.replace(/^(\d{2})(\d{8})(\d)$/, "$1-$2-$3") : "XX-XXXXXXXX-X",
    email: contactEmail,
    emailUri: encodeURIComponent(contactEmail).replace("%40", "@"),
    price: `$${SUBSCRIPTION_PRICE_ARS.toLocaleString("es-AR")}`,
    trial: `${TRIAL_DAYS} días`,
  };

  return {
    appType: "mpa",
    build: {
      rolldownOptions: { input: ["index.html", "terminos/index.html", "privacidad/index.html", "guias/certificado-arca/index.html"] },
    },
    plugins: [{
      name: "sur-uno-pages",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          const page = html.replace(/<!-- (header|footer) -->/g, (_, part) =>
            readFileSync(new URL(`./partials/${part}.html`, import.meta.url), "utf8"),
          );
          const rendered = page.replace(/{{(\w+)}}/g, (_, key) => escapeHtml(fields[key]));
          return configured ? rendered : rendered.replace("<head>", '<head><meta name="robots" content="noindex">')
            .replace("<body>", '<body><aside class="preview">Vista previa con datos de contacto de ejemplo</aside>');
        },
      },
    }],
  };
});
