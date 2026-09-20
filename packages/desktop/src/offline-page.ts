function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The page shown while the app cannot be reached, as a `data:` URL so it
 * needs no file next to the bundle. It has no script: the shell retries on
 * its own, and the button is a plain link back to the app.
 */
export function offlinePageUrl(input: { appUrl: string; title: string }): string {
  const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    font: 16px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
  main { max-width: 28rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.5rem; margin: 0 0 .5rem; }
  p { margin: 0 0 1.5rem; opacity: .75; }
  a { display: inline-block; padding: .625rem 1.25rem; border-radius: .5rem;
    background: CanvasText; color: Canvas; text-decoration: none; font-weight: 600; }
</style>
</head>
<body>
<main>
  <h1>Sin conexión</h1>
  <p>No se pudo abrir ${escapeHtml(input.title)}. Revisá la conexión a internet:
  la aplicación vuelve a intentar sola cada pocos segundos.</p>
  <a href="${escapeHtml(input.appUrl)}">Reintentar ahora</a>
</main>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
