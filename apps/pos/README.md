# pos

Punto de venta (caja de supermercado) multiusuario que emite Factura C
electrónica vía `@arca-sdk/core` (WSAA + WSFEv1). Autenticación con Clerk,
datos en su propio deployment de Convex (independiente del de `apps/web`).

Cada usuario (sujeto de Clerk) tiene su propio catálogo de productos, su
configuración de ARCA (CUIT, punto de venta, certificado y clave privada,
cifrados con AES-256-GCM antes de llegar a Convex) y su historial de facturas.

## Flujo

1. Iniciar sesión y, la primera vez, cargar credenciales en **Configuración**
   y productos en **Catálogo** (hay un botón para sembrar productos de
   ejemplo; los códigos cortos `1234` y `5678` permiten probar sin lector).
2. En **Caja**, escanear (o tipear) un código de barras y Enter lo agrega al
   ticket. El campo solo entiende códigos, como en una caja registradora
   clásica: el lector nunca depende de una lista y un código desconocido
   avisa en vez de agregar el producto que más se le parece. Si el cliente
   pide un producto por nombre, **Buscar** (o `F3`) abre la búsqueda
   (`@arca-sdk/core/search`), que tolera acentos faltantes, errores de
   tipeo, palabras en cualquier orden y espacios de menos ("cocacola");
   ↑/↓ eligen, Enter agrega y el foco vuelve al campo de código. La caja
   arma en el navegador una copia compacta de todo el catálogo (id, código,
   nombre, precio y descuento; ~1,3 MB para 17k productos), cargada una vez
   y renovada cuando el catálogo cambia, y tanto la búsqueda por nombre
   como cada lectura del lector se resuelven contra esa copia, sin ir al
   servidor. Si el código ya está en el ticket **no** se crea otra línea:
   se suma 1 a la cantidad y la línea se mueve al final, para que lo último
   escaneado quede siempre abajo, junto al total.
3. **Facturar** resuelve los precios del lado del servidor contra el catálogo
   en Convex, pide a WSFE el último comprobante autorizado y solicita el CAE
   del siguiente. WSFEv1 autoriza totales, no líneas: el detalle de items se
   guarda junto a la factura en Convex y vive en el ticket impreso. Cada
   línea se copia tal como se cobró (código, nombre, precio unitario,
   alícuota, descuento y total) sin referencia al producto, así el historial
   no cambia si después el producto se edita o se elimina.
4. Eliminar un producto en **Catálogo** lo marca como eliminado
   (`deletedAt`) en vez de borrar la fila: deja de aparecer en la caja, en
   el catálogo y en las etiquetas, su historial de stock se conserva (y
   vuelve a verse si el producto se carga de nuevo) y su código puede volver
   a cargarse: la fila revive con los datos nuevos, sin arrastrar descuento,
   peso ni stock anteriores.

## Cortes de conexión

La caja está pensada para seguir operando durante un corte de red, que en
Argentina puede durar varios minutos:

- Mientras la pestaña siga abierta, escanear y buscar por nombre funcionan
  igual, porque la copia del catálogo ya está en memoria. Recargar la
  página sí necesita conexión (Clerk y el servidor).
- Si la copia todavía no terminó de cargarse (los primeros segundos después
  de abrir la caja), cada lectura consulta al servidor con un límite de
  5 segundos: si no responde, la caja avisa que el código **no** se agregó
  y hay que volver a escanearlo cuando vuelva la conexión. Una consulta a
  Convex sin ese límite quedaría esperando en silencio y agregaría la línea
  minutos después, cuando el cajero ya la escaneó de nuevo.
- Un cartel arriba de cada página avisa cuando no hay conexión con el
  servidor (se combina el estado de red del sistema con el WebSocket de
  Convex, con 2 segundos de gracia para no parpadear en una reconexión).
- Facturar y registrar ventas necesitan el servidor (y, para la factura,
  ARCA). Si el pedido no sale, el ticket queda armado y se muestra un
  mensaje claro; reintentar es seguro porque cada operación lleva una clave
  de idempotencia.
- La copia del catálogo puede quedar desactualizada durante el corte (un
  precio cambiado desde otra terminal, por ejemplo): eso solo afecta lo que
  muestra la pantalla, porque al facturar o registrar la venta el servidor
  vuelve a fijar el precio de cada línea contra el catálogo real.

## Ítems fuera del catálogo

**Caja → Ítem manual** (o `F2`) abre un formulario con descripción, precio
unitario, cantidad y, para un Responsable Inscripto, la alícuota de IVA. La
descripción arranca en "Almacen" y el foco cae en el precio, así que
`F2` → precio → `Enter` alcanza para la mayoría de los casos. El
ítem entra al ticket como una línea más (se edita y se deshace igual que una
escaneada) pero **no** se guarda en el catálogo: sirve para un servicio, una
bolsa o un producto sin código; lo que se vende seguido va al catálogo. Es la
única línea cuyo precio viene del navegador: el servidor lo acota y valida la
alícuota, y como no hay producto detrás no mueve stock. En el historial y en
el ticket impreso la línea aparece con su descripción.

## Comprobantes

**Comprobantes** lista las facturas y las ventas sin factura de un día (hoy por
defecto; el día va en la URL, `/history?date=2026-09-13`), con el total
facturado, el total sin factura y el detalle de ítems de cada ticket, y
permite reimprimirlos. El resultado que muestra la caja después de facturar
es solo de pantalla; todo lo emitido queda en Convex (`invoices` y `sales`)
y se consulta desde acá. Al reimprimir, los datos fiscales (CUIT, punto de
venta, CAE, importes, ítems) salen de la fila guardada; el encabezado del
negocio (nombre, domicilio, ingresos brutos) se toma de la configuración
actual, no de una copia tomada al emitir.

## Importar el catálogo de otro sistema

**Catálogo → Importar del sistema anterior** acepta el `ARTICULOS.DBF` de un
punto de venta anterior (tabla Visual FoxPro). El archivo se lee en el
navegador (`src/lib/dbf.ts` + `src/lib/legacy-catalog.ts`) y se envía a
Convex en lotes de 500 (`products.importProducts`). Se importan código de
barras, nombre largo, precio de venta, alícuota de IVA y, opcionalmente, el
stock; las filas borradas se omiten y un código repetido conserva su fila
modificada más recientemente. Un código ya existente actualiza nombre, precio
e IVA y conserva descuento y stock, así que repetir la importación no
duplica.

## Etiquetas de balanza y códigos propios

**Configuración → Balanza con etiquetas** guarda las plantillas EAN-13 de la
balanza (por ejemplo `200PPPIIII00` con 0 decimales: cabecera fija, PLU de 3
dígitos, importe de 4 dígitos en pesos). El artículo se carga en el catálogo
con cabecera + PLU (`200209`); al escanear la etiqueta la caja la reconoce por
la plantilla, busca ese artículo y arma la línea con el importe impreso (o,
con un campo C de cantidad, con el precio por kilo del catálogo por la
cantidad). El servidor vuelve a leer el código con las mismas plantillas al
facturar, así que el importe nunca viene del navegador. La lógica está en
`src/lib/barcodes.ts`, que también tolera códigos cortos que el lector
entrega rellenados con ceros o con dígito de control.

## Tipos de comprobante

La **Condición frente al IVA** del emisor (en Configuración) decide qué
comprobante emite la caja:

- **Monotributo** → Factura C (única opción).
- **Responsable Inscripto / Sociedad** → Factura **B** por defecto (consumidor
  final, con DNI/CUIT opcional) y Factura **A** solo a pedido del cajero, que
  exige el CUIT del receptor y su condición de IVA (RI o variantes de
  Monotributo, según el Anexo de RG 5616).

Los precios del catálogo son finales (IVA incluido). Para todas las clases el
servidor deriva el neto por alícuota (21%, 10,5%, etc., configurable por
producto en el Catálogo) con redondeo half-even y el IVA discriminado se
imprime en el ticket y se guarda en el historial. Para A/B además arma el
array `AlicIva` y envía `ImpNeto`/`ImpIVA`; para C envía el total como neto
sin array de IVA, tal como exige el manual (docs/arca-wsfev1-reference.md
§4.4): el servicio rechaza cualquier IVA en un comprobante C, así que la
discriminación queda solo en el ticket.

## Setup

1. `npx convex dev` (crea el deployment, escribe `VITE_CONVEX_URL` en
   `.env.local` y regenera `convex/_generated`).
2. En el deployment de Convex:
   `npx convex env set CLERK_FRONTEND_API_URL https://tu-app.clerk.accounts.dev`
3. Completar `.env.local` a partir de `.env.example`: claves de Clerk
   (con una plantilla JWT llamada `convex`) y `CONFIG_ENCRYPTION_KEY`
   (`openssl rand -base64 32`).

## Comandos

```sh
pnpm dev    # http://localhost:4001
pnpm build
pnpm check
pnpm test   # unit tests del carrito, códigos de barras, catálogo legado y fechas (src/lib/*.test.ts)
```
