# pos-desktop

Versión de escritorio de `apps/pos`, que existe por una razón: **imprimir en
impresoras de red**, algo que un navegador no puede hacer (no abre sockets).
Es una ventana de Electron que muestra el POS desplegado
(`https://pos.sur.uno`) y le agrega ese único puente nativo. No lleva una copia de la aplicación
adentro, así que todo lo que sale a producción en la web llega a las cajas de
escritorio en el mismo momento, con el mismo aviso de "Hay una versión nueva".

La ventana en sí vive en `packages/desktop` (`@arca-sdk/desktop`), pensada para
que `apps/restaurant` tenga su versión de escritorio con otro `main.ts` igual
de corto que el de acá.

## Por qué no empaqueta el POS

El POS es una aplicación con servidor (TanStack Start + Nitro): las funciones
de servidor hablan con ARCA y descifran el certificado de cada usuario con
`CONFIG_ENCRYPTION_KEY`, y validan la sesión con `CLERK_SECRET_KEY`. Meter ese
servidor en el instalador sería repartir esas dos claves a cada comercio. Como
la caja igual necesita internet para Convex y para ARCA, abrir el sitio
desplegado no le saca nada, y además mantiene el origen `https://pos.sur.uno`
que Clerk ya conoce (`authorizedParties` en `apps/pos/src/start.ts`).

## Impresión

El código de impresión es uno solo, `@arca-sdk/print`, y elige el transporte
según **Configuración → Impresora de tickets** (se guarda por computadora):

| Conexión | Web (Chrome/Edge) | Escritorio | Cómo |
|---|---|---|---|
| USB | sí | sí | WebUSB |
| Puerto serie | sí | sí | Web Serial |
| Red (TCP 9100) | no | **sí** | `window.arcaDesktop.printTcp` → `node:net` en el proceso principal |

El puente (`packages/desktop/src/bridge.ts`) es todo lo que la página puede
pedirle al proceso principal, y está acotado a propósito, porque la página es
contenido remoto: solo el frame principal del POS puede usarlo, solo hacia
IPs privadas (10/8, 172.16/12, 192.168/16, 169.254/16) y hasta 1 MB. Además
la página no decide a qué impresora se imprime: la primera vez que aparece
una IP y puerto, la ventana le pregunta al operador en un diálogo nativo (que
la página no puede contestar) y guarda la respuesta de su lado. Sin eso, una
página alterada podría escribirle a cualquier equipo de la red del comercio.

Para USB y serie, Electron no trae el selector de dispositivos del navegador
ni recuerda la elección; la ventana muestra el suyo y guarda lo elegido en
`printer-devices.json` (carpeta de datos del usuario). Solo ese dispositivo
queda autorizado. `Ctrl+Shift+U`, o "Elegir otra impresora" en la
configuración, lo olvida.

## Qué más hace la ventana

- **Etiquetas (`window.print()`).** Abre el diálogo de impresión del sistema,
  igual que en la web; la pregunta "¿salieron bien?" sigue valiendo.
- **Atajos.** No hay barra de menú (en Windows y Linux), así que `Alt` no la
  abre en medio de un `Ctrl+Alt+Enter` y no existen `Ctrl+R`, `F5`, `Ctrl+W`
  ni `F12` para perder la venta en pantalla. Quedan `F11` (pantalla completa)
  y `Ctrl` `+` / `-` / `0` (zoom, que se recuerda).
- **Cerrar** pide confirmación cuando hay una sesión abierta.
- **Sin conexión al abrir:** muestra un aviso y entra sola cuando el POS
  vuelve a responder (`/version`).
- **Inicio de sesión con Google.** El ida y vuelta ocurre dentro de la ventana
  y el user agent no menciona Electron, porque Google rechaza los navegadores
  embebidos. La ventana solo sale del POS hacia los hosts de `authHosts`
  (`src/main.ts`: Clerk y Google), tanto por enlaces como por redirecciones;
  cualquier otro enlace se abre en el navegador del sistema. Si se habilita
  otro proveedor en Clerk hay que agregar su host ahí: un salto bloqueado
  queda en el log como `navigation external: <origen>`.
- Una sola instancia, y recuerda tamaño, posición y pantalla completa.

## Desarrollo

```sh
pnpm --filter pos dev            # el POS local, en otra terminal
pnpm --filter pos-desktop start  # abre http://localhost:<PORT de apps/pos/.env.local>
POS_URL=https://pos.sur.uno pnpm --filter pos-desktop start
```

El primer `start` descarga el binario de Electron (`pnpm install` no lo baja,
ver `allowBuilds` en `pnpm-workspace.yaml`). `Ctrl+Shift+I` abre las
herramientas de desarrollo; en la aplicación instalada no.

Para iniciar sesión contra el POS local, Clerk tiene que aceptar ese origen,
igual que en el navegador.

## Instaladores

```sh
pnpm --filter pos-desktop dist      # release/: NSIS (Windows), AppImage y deb (Linux), dmg (macOS)
pnpm --filter pos-desktop dist:dir  # solo la carpeta sin empaquetar, para probar rápido
```

Cada sistema se empaqueta en ese sistema. Variables del build:

- `POS_URL`: el POS que abre la aplicación instalada (por defecto producción).
  La instalada ignora `POS_URL` al ejecutarse.
- `DESKTOP_UPDATE_URL`: dónde busca versiones nuevas de la ventana
  (electron-updater, proveedor "generic": una carpeta pública con los
  instaladores y su `latest*.yml`). Sin esto la ventana no se actualiza sola;
  el POS de adentro sí, siempre. Una versión nueva se instala al cerrar la
  aplicación, nunca en medio del turno.

Pendiente antes de repartirlo: íconos (`build/icon.*`), firma de código en
Windows y macOS, y el lugar público donde publicar las actualizaciones (el
repositorio es privado, así que los releases de GitHub no sirven tal cual).

## En Linux y Windows, la impresora

- **Red:** nada que instalar. La impresora necesita IP fija (o reservada en el
  router).
- **Serie:** en Linux el usuario tiene que estar en el grupo `dialout`. La
  velocidad es la del autotest de la impresora.
- **USB:** lo mismo que en Chrome: en Linux hace falta la regla udev y liberar
  `usblp`; en Windows la impresora tiene que usar el driver WinUSB (Zadig).
  Donde eso sea un problema, red o serie lo evitan.
