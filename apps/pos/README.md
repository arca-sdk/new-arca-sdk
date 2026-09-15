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
   ↑/↓ eligen, Enter agrega y el foco vuelve al campo de código. El índice
   se arma en el navegador con una proyección compacta de todo el catálogo
   (id, código, nombre y precio; ~1,3 MB para 17k productos) cargada una
   vez y renovada cuando el catálogo cambia; la línea se agrega siempre con
   el precio que devuelve el servidor. El lector se reconoce por el ritmo
   de las teclas (todo el código en milisegundos y Enter al final), así
   que una lectura entra al ticket aunque el foco esté en la búsqueda, el
   ítem manual o el descuento: lo que el lector tipeó en ese campo se
   retira y su Enter no dispara nada más. Si el
   código ya está en el ticket **no** se crea otra línea: se
   suma 1 a la cantidad y la línea se mueve al final, para que lo último
   escaneado quede siempre abajo, junto al total. Una cantidad adelante
   del código (`3*1234`, también `3x1234`) agrega esa cantidad de una vez,
   como la tecla × de una registradora.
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

## Ítems fuera del catálogo

El camino corto es una **tecla de departamento** en el campo de código,
como en una caja registradora clásica: la tecla y el precio, y Enter. `a1500`
agrega "Almacen" a $1500; `f1500,50` agrega "Frutos secos" a $1500,50 y
`3*a1500` agrega tres "Almacen" a $1500 (la cantidad adelante funciona igual
que con un código). Las teclas se cargan en **Configuración → Teclas de
departamento** (de 1 a 3 letras, una descripción y, para un Responsable
Inscripto, la alícuota; si no se fija, va la general), se guardan en Convex
(`posSettings.departments`) y se listan debajo del campo; hasta que se
guardan las propias rigen las de `src/lib/departments.ts` (`a` Almacen y `f`
Frutos secos), y una lista vacía las apaga. Como un código de barras es todo
dígitos, letras seguidas de un precio nunca se confunden con uno; unas letras
que no son tecla siguen yendo a la búsqueda de código. Una tecla de más de
una letra (`fs1500`) sí puede pisar un código interno que empiece con esas
letras y siga con números, así que conviene elegirlas mirando los códigos
propios.

Para un ítem que necesita otra descripción, cantidad o alícuota, **Caja →
Ítem manual** (o `F2`) abre un formulario con descripción, precio unitario,
cantidad y, para un Responsable Inscripto, la alícuota de IVA. La
descripción arranca en la primera tecla de departamento ("Almacen" con las
teclas por defecto; "Varios" sin teclas) y el foco cae en el precio (si ya había un
precio tipeado en el campo de código al apretar `F2`, el formulario arranca
con él), así que `F2` → precio → `Enter` también alcanza. El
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

## Etiquetas de góndola

**Etiquetas** arma hojas A4 (comunes o autoadhesivas de 65, 40 o 24) con el
código de barras, el nombre, el precio final y sin IVA y, si hay peso
cargado, el precio por kilo. La lista sale ordenada del producto **modificado
más recientemente** al más antiguo y se acota a un período: pendientes de
imprimir (por defecto), hoy, últimos 7 o 30 días, desde una fecha o todo el
catálogo; la búsqueda respeta el período elegido. Cuenta como modificación
un cambio en lo que la etiqueta imprime (nombre, precio, alícuota o peso):
las mutaciones de productos anotan la fecha en `products.labelChangedAt` y
marcan el producto como pendiente (`labelPending`); un ajuste de stock, un
descuento o una reimportación que no cambia nada no tocan ninguna de las
dos, así que no piden etiqueta nueva. **Imprimir** abre el diálogo del
navegador y, al cerrarse (el navegador no avisa si se imprimió o se
canceló), la página pregunta si las etiquetas salieron bien; al confirmar,
saca de pendientes los productos impresos (`products.markLabelsPrinted`),
cada uno con la fecha de los datos que fueron al papel, así que un producto
editado mientras el diálogo estaba abierto sigue pendiente, porque su
etiqueta recién impresa ya quedó vieja. Los que no se imprimieron siguen en
la cola. Si se responde que no, o el diálogo se canceló, la selección sigue
armada y se puede volver a imprimir; para reimprimir algo ya impreso se
elige otro período. Las filas cargadas antes de que existieran estos
campos no tienen fecha: cierran la lista de "todo el catálogo", no entran en
ningún período y no están pendientes.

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
