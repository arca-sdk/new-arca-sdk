# Sur Uno

Sitio público en español de `sur.uno`. Vite genera tres páginas estáticas
(`/`, `/terminos/` y `/privacidad/`). La caja de ejemplo funciona en el navegador
sin acceder al POS, a ARCA ni a Rebill. El enlace **Ingresar** lleva a
`https://pos.sur.uno/` desde las tres páginas. Los botones de prueba gratuita
llevan al registro del POS en `https://pos.sur.uno/sign-up`.

Para probar la demo, abrí la búsqueda con **Ver demo** o F3, escribí
`cafe` o el código `1234` y presioná Enter. Cambiá las cantidades y el medio
de pago. **Simular venta** genera un ticket de prueba con el detalle y el total.
**Armar otro ticket** vuelve a la caja vacía.

## Desarrollo

Desde la raíz del repositorio, ejecutá `pnpm --filter landing dev`.
Para probar el resultado de producción, ejecutá `pnpm --filter landing build`
y después `pnpm --filter landing preview`. Las pruebas de las páginas se
ejecutan con `pnpm --filter landing test`.

Los datos de contacto se incorporan al HTML al compilar. Para verlos localmente,
definí estas tres variables en `apps/landing/.env.local` (ignorado por Git).

- `LANDING_NAME` contiene el nombre legal completo.
- `LANDING_CUIT` contiene los 11 dígitos del CUIT, con o sin guiones.
- `LANDING_EMAIL` es el correo público de contacto y bajas.

Si falta algún dato, se muestran valores de ejemplo con un aviso y se pide
a los buscadores que no indexen la vista previa. El build de producción en
Vercel falla en ese caso.

## Publicación

Creá un proyecto de Vercel independiente para `sur.uno` con directorio raíz
`apps/landing`, preset Vite, comando `pnpm run build` y salida `dist`.
Configurá las tres variables en producción, con las variables de sistema de
Vercel habilitadas (`VERCEL_ENV`). Mantené `pos.sur.uno` en el proyecto del POS.

Antes de publicar, revisá los textos legales, el domicilio del responsable y
la atención de solicitudes de baja por correo. Verificá que el precio y la
prueba de `vite.config.js` coincidan con la oferta del POS. La prueba sin tarjeta
la controla el POS. Para evitar una segunda prueba, el plan mensual en Rebill
debe cobrar al suscribirse, sin días de prueba adicionales.
