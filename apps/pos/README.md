# pos

Punto de venta (caja de supermercado) multiusuario que emite Factura C
electrónica vía `@arca-sdk/core` (WSAA + WSFEv1). Autenticación con Clerk,
datos en su propio deployment de Convex (independiente del de `apps/web`).

Cada negocio es una organización de Clerk, y es el dueño de todo: su catálogo
de productos, su configuración de ARCA (CUIT, punto de venta, certificado y
clave privada, cifrados con AES-256-GCM antes de llegar a Convex) y su
historial de facturas. Los usuarios que pertenecen al negocio comparten esos
datos; un usuario trabaja para un solo negocio (ver "Negocios").

## Conexión con ARCA

En Configuración, un administrador puede conectar su propio CUIT desde el
navegador. La opción web envía la clave fiscal por HTTPS al servidor del POS
para una sola sesión de Playwright. Para ingresar la clave únicamente en ARCA,
usá el POS de escritorio o la [guía manual](../landing/guias/certificado-arca/index.html).

- El endpoint `POST /api/arca/connect` exige el origen exacto que acepta
  Clerk. En una vista previa con dominio propio, configurá `CLERK_APP_ORIGIN`.
  No habilites registros de cuerpos HTTP, trazas de Playwright ni grabaciones.
- El build de Vercel incluye Chromium y Playwright mediante
  [nitro.config.ts](nitro.config.ts). El navegador tiene un límite de 180
  segundos. Dejá margen para cerrar el proceso y responder a la aplicación.
- Desplegá el esquema y las funciones de Convex junto con el POS. Se usan las
  credenciales existentes de Clerk y `CONFIG_ENCRYPTION_KEY`. La configuración
  anterior sigue activa hasta confirmar. Convex limita el ingreso a cuatro
  intentos por 15 minutos por usuario, negocio y CUIT.
- Si se interrumpe el pedido, elegí **Recuperar conexión** en el mismo negocio
  y entorno. La reserva se libera en hasta cuatro minutos. La copia cifrada
  vence en 24 horas. Si falta el certificado, revisá el alias en ARCA.
  Descartar la solicitud no revoca permisos ni certificados.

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
   ↑/↓ eligen, Enter agrega y el foco vuelve al campo de código. Con
   **Buscar** abierto, escanear reemplaza la consulta y muestra el producto,
   su precio y el stock. Se puede escanear otro, agregar con Enter o un clic,
   o salir con Esc sin cambiar el ticket. Un código escaneado se resuelve
   igual que en la caja, incluidas las etiquetas de balanza, y nunca se
   reemplaza por un producto parecido. La caja
   arma en el navegador una copia compacta de todo el catálogo (id, código,
   nombre, precio y promoción, más el descuento anterior si lo tiene; ~1,3 MB
   para 17k productos) y se suscribe a la lista de promociones. La copia se
   descarga entera una vez por navegador y queda guardada en él (IndexedDB,
   una por deployment y negocio); cuando el catálogo cambia, la caja pide
   solo los productos que cambiaron desde la versión que tiene (cada
   escritura que cambia lo que la caja guarda de un producto lo marca con la
   versión nueva del catálogo). Así, ni pasar por otra página y volver, ni
   recargar la página, ni reiniciar la caja la descargan de nuevo. Si la
   base se reinicia (`pnpm convex:reset`), la caja lo nota y la descarga
   entera otra vez. Tanto la búsqueda por nombre
   como cada lectura del lector se resuelven contra esa copia, sin ir al
   servidor. El lector se reconoce por el ritmo
   de las teclas (todo el código en milisegundos y Enter al final), y una
   lectura entra al ticket solo desde el campo de código. La caja rechaza
   la lectura si está abierta la ayuda (`F1`), el ítem manual (`F2`),
   la lista de últimos tickets (`F4`) o la vista previa. Esas ventanas
   tapan el ticket y una línea agregada detrás pasaría inadvertida hasta
   el cobro. También la rechaza si el cajero estaba escribiendo en otro
   campo, como el descuento o el CUIT del receptor, y devuelve el foco al
   campo de código. En los dos casos la caja avisa que no se agregó y que
   hay que escanearlo de nuevo; con una ventana abierta, el aviso que
   frena la caja aparece aunque esté apagado en **Configuración**, porque
   la ventana tapa el error en rojo. Lo que el lector tipeó en el campo se
   retira y su Enter no dispara ninguna acción, aunque el ítem manual
   ya tenga precio. Con el foco fuera de todo campo (en la página o en
   un botón, después de tocar +/− en una línea o el medio de pago) la
   lectura sí entra, y el foco vuelve al campo de código. Si el
   código ya está en el ticket **no** se crea otra línea: se
   suma 1 a la cantidad y la línea se mueve al final, para que lo último
   escaneado quede siempre abajo, junto al total. Una cantidad adelante
   del código (`3*1234`, también `3x1234`) agrega esa cantidad de una vez,
   como la tecla × de una registradora; también vale tipear `3*` en el
   campo y escanear. Después de agregar, el código queda en el campo,
   seleccionado, como en el campo de código del **Catálogo**: Enter agrega
   otra unidad, para el producto que venía de a dos y se escaneó una sola
   vez, y lo próximo que se tipee o escanee lo reemplaza. Queda solo el
   código, sin la cantidad (después de `3*1234`, Enter agrega una), y una
   tecla de departamento queda igual (`a1500`). Un ítem manual vacía el
   campo, para que Enter nunca agregue algo que ya no es lo último
   agregado, y también facturar o registrar la venta, para que no pase al
   ticket del cliente siguiente. Ese código no es algo que tipeó el cajero,
   así que `Ctrl+Z` sigue deshaciendo el ticket y no el campo. Una barra
   adelante de un número (`/10`, la tecla ÷ del teclado numérico) pone ese porcentaje de descuento global al
   ticket, el mismo que el campo **Descuento global** de abajo, y `/` sola
   lo saca; un porcentaje mal tipeado queda en el campo con su error, no
   se pierde en silencio. La pantalla de la caja la ve también el cliente, así
   que muestra solo el ticket y el total. El botón **Menú** de la esquina
   superior derecha reúne todas las secciones disponibles para el usuario y
   la opción **Cerrar sesión**. Las instrucciones (teclas, sintaxis del campo,
   teclas de departamento) están en la ayuda (`F1`).
   Si un cliente vuelve por el ticket o pregunta cuánto pagó,
   **Últimos tickets** (o `F4`) abre los últimos 10 comprobantes emitidos,
   con el total y los ítems de cada uno. El cliente no ve la recaudación del día.
   **Vista previa** muestra cómo saldría el comprobante en el papel elegido
   (58 u 80 mm), incluso sin impresora conectada. Desde ahí se puede
   imprimir o volver con `Esc`. Para imprimir en un paso, usar **Imprimir**
   junto a **Vista previa**.
   Cada línea se cobra con la **promoción** del producto, que es una sola
   (ver "Promociones"). Las líneas cobradas por la misma promoción
   suman sus unidades entre sí, así el cliente arma el 2x1 o el pack
   mezclando sabores (cuatro sabores de una galletita en la misma promo
   hacen dos packs). Las unidades se ordenan de la más cara a la más
   barata y se agrupan en ese orden, así que el sobrante que paga lista son
   las más baratas: en un NxM, en cada grupo las gratis son las más baratas
   del grupo ("se bonifica la unidad de menor valor"); en un pack, el pack
   lo forman las más caras y su precio se reparte entre las líneas en
   proporción a lo que pusieron. Es el agrupamiento que menos cobra, así que
   combinar nunca sale más caro que cobrar cada línea por separado. La caja
   resuelve la promoción con su copia del catálogo al escanear y vuelve a
   aplicarla a las líneas del ticket si la lista de promociones llega o
   cambia después (sin sumar un paso de deshacer); el servidor la resuelve
   otra vez contra el catálogo vivo al facturar.
3. **Facturar** toma la operación en Convex y en esa misma transacción lee
   la configuración cifrada y los precios vigentes. Si ya había un ticket
   pendiente, conserva sus líneas. Pide a WSFE el último comprobante,
   guarda el número que va a solicitar en Convex y recién entonces pide el
   CAE. Antes de imprimir guarda la respuesta y actualiza el stock y los
   acumulados en otra transacción. WSFEv1 autoriza los totales de la factura.
   Convex conserva el detalle de los ítems para el ticket impreso. Cada
   línea se copia tal como se cobró (código, nombre, precio unitario,
   alícuota, descuento y total) sin referencia al producto, así el historial
   no cambia si después el producto se edita o se elimina.
4. Eliminar un producto en **Catálogo** lo marca como eliminado
   (`deletedAt`) en vez de borrar la fila: deja de aparecer en la caja, en
   el catálogo y en las etiquetas, su historial de stock se conserva (y
   vuelve a verse si el producto se carga de nuevo) y su código puede volver
   a cargarse: la fila revive con los datos nuevos, sin arrastrar descuento,
   contenido ni stock anteriores.

## Tiempo hasta la impresión

Una vez autenticada la sesión, la caja inicia la conexión HTTPS para consultar
el último comprobante mientras Convex toma la operación. El entorno que muestra
la caja solo sirve para anticipar la conexión. Si cambió, el servidor la descarta
y usa el entorno que devuelve Convex. Todavía no se envió ningún dato de la venta.

Al emitir una factura o una nota de crédito, el POS abre la segunda conexión
HTTPS a WSFE mientras consulta el último número autorizado. Recién envía
el pedido de CAE cuando Convex confirma que guardó el número a solicitar.
Si la conexión anticipada no está disponible, abre una nueva. La caja espera
que se guarde el resultado antes de enviar el primer comando USB. Ver las
[mediciones y el procedimiento de verificación](../../docs/pos-invoice-latency.md).

## Cortes de conexión

La caja está pensada para seguir operando durante un corte de red, que en
Argentina puede durar varios minutos:

- Mientras la pestaña siga abierta, escanear y buscar por nombre funcionan
  igual, porque la copia del catálogo ya está en memoria, también después
  de pasar por otra página y volver a la caja. Recargar la página sí
  necesita conexión (Clerk y el servidor).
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
  ARCA). Mientras el cartel de "sin conexión" está a la vista, esos botones
  quedan deshabilitados y lo dicen; escanear y consultar precios sigue
  andando.
- Todo corte se ve igual, sea cual sea su causa. El pedido se manda siempre
  en el momento (`networkMode: "always"`): React Query, por defecto, retiene
  una mutación mientras el navegador dice estar sin red y la manda solo
  cuando vuelve, es decir, una factura emitida minutos después sin que nadie
  la pida, con la caja trabada en "Facturando…" hasta entonces.
- La espera de un pedido está acotada, porque mientras dura no se puede
  tocar el carrito: falla apenas se detecta que no hay conexión, y a más
  tardar a los 10 segundos (ticket, devolución de un ticket) o 30 segundos
  (factura, nota de crédito, que dependen de ARCA). Sin ese límite, detrás de
  un router que perdió su salida a internet la caja quedaría trabada hasta
  que el navegador se rindiera, varios minutos después.
- Un pedido que falla por la conexión puede haber llegado igual al servidor.
  Reintentar el mismo ticket es seguro porque cada operación lleva una clave
  de idempotencia; si el ticket se cambia, la clave es otra, y por eso el
  mensaje pide revisar antes los últimos tickets.
- El carrito vive solo en la página: no se guarda en ningún lado, y una
  recarga lo pierde. El mensaje de error lo dice así, sin prometer que el
  ticket "queda" en algún lugar.
- La copia del catálogo puede quedar desactualizada durante el corte (un
  precio cambiado desde otra terminal, por ejemplo): eso solo afecta lo que
  muestra la pantalla, porque al facturar o registrar la venta el servidor
  vuelve a fijar el precio de cada línea contra el catálogo real.

## Actualizaciones

Una caja abierta durante días sigue corriendo el código con el que se cargó,
aunque el servidor (y las funciones de Convex) ya cambiaron; ese desfase es
lo que produce errores raros hasta que alguien recarga. Para que no dependa
de acordarse:

- Cada build queda marcado con el commit del que salió (`APP_VERSION`, vía
  `define` en `@arca-sdk/config/vite`; en Vercel se toma de
  `VERCEL_GIT_COMMIT_SHA`). `GET /version` devuelve el del servidor, con
  `Cache-Control: no-store`.
- Mientras la pestaña está visible, la página pregunta cada 60 segundos (y
  al volver al frente o al recuperar la red) si el servidor corre otro build
  (`useAppUpdate` en `@arca-sdk/ui/lib/app-update`). Si es así, un cartel
  arriba del ticket y en las páginas de administración ofrece **Actualizar**.
  Nunca recarga solo: un ticket a medio armar vive en el navegador y se
  perdería. La versión que corre se ve en la ayuda (`F1`) y al pie de las
  páginas de administración, para comparar con lo que se acaba de subir.
- Las páginas y las rutas del servidor salen con `Cache-Control: no-store`
  (middleware en `src/start.ts`), así ningún proxy ni el navegador vuelven
  a servir un HTML viejo después de un deploy; los assets con hash en
  `/assets` siguen siendo inmutables. Si un chunk ya no existe en el servidor
  (deploy en el medio de una navegación), TanStack Router recarga la página
  una vez por su cuenta.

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
cantidad y, para un Responsable Inscripto, la alícuota de IVA. El foco cae en
la descripción, con el nombre del primer departamento seleccionado ("Almacen"
con las teclas por defecto, "Varios" sin teclas). Si ya tipeaste el precio en
el campo de código, `F2` lo conserva y podés escribir otra descripción o
aceptar la sugerida con `Enter`. El código que dejó el último producto en el
campo no se toma como precio.

El ítem entra al ticket como una línea más (se edita y se deshace igual que una
escaneada) pero **no** se guarda en el catálogo: sirve para un servicio, una
bolsa o un producto sin código; lo que se vende seguido va al catálogo. Es la
única línea cuyo precio viene del navegador: el servidor lo acota y valida la
alícuota, y como no hay producto detrás no mueve stock. En el historial y en
el ticket impreso la línea aparece con su descripción.

## Comprobantes

**Comprobantes** lista las facturas, las ventas sin factura y las
devoluciones de un día (hoy por defecto; el día va en la URL,
`/history?date=2026-09-13`), con el total facturado, el total sin factura
(ambos netos de notas de crédito y devoluciones) y el detalle de ítems de
cada ticket, y permite reimprimirlos o devolver productos. El resultado que muestra la caja después de facturar
es solo de pantalla; todo lo emitido queda en Convex (`invoices` y `sales`)
y se consulta desde acá (los últimos 10, también desde la caja con `F4`). Al reimprimir, los datos fiscales (CUIT, punto de
venta, CAE, importes, ítems) salen de la fila guardada; el encabezado del
negocio (nombre, domicilio, ingresos brutos) se toma de la configuración
actual, no de una copia tomada al emitir.

## Devoluciones

Cuando un cliente trae algo de vuelta, la venta se busca desde la caja con
**Devolución** (`F8`), aunque sea de otro día. Un solo campo acepta:

- el **código del ticket**: cada ticket y factura que imprime la caja lleva al
  pie un código de barras (CODE128 con el tipo, 1 ticket o 2 factura, y el
  instante de emisión en milisegundos, que las dos tablas ya indexan por
  negocio), así que escanearlo abre esa venta; una reimpresión de un ticket
  viejo también lo trae;
- el **número de factura**, solo o con el punto de venta (`123`,
  `0001-00000123`), para un ticket impreso antes del código;
- el **producto** que trae el cliente (escaneado o, con **Por nombre**,
  buscado): lista los últimos tickets de los 90 días anteriores que lo
  vendieron y todavía tienen unidades por devolver. Los días salen del
  acumulado diario por producto, así que solo se leen los días en que se
  vendió; la búsqueda se corta en un tope de lecturas y **Buscar más atrás**
  sigue desde ahí.

Un escaneo que encuentra un solo ticket abre su devolución directamente, y
si se lo encontró por el producto, ya con una unidad marcada. También se
puede llegar desde **Últimos tickets** (`F4`) o **Comprobantes**. **Devolver
o cambiar** abre la devolución: cuántas unidades vuelven de cada línea (una parte o
todo; con el escáner, cada producto escaneado marca una unidad de su línea,
sin buscarla), si los productos **vuelven al stock** (se desmarca cuando
volvieron dañados o vencidos) y en qué medio se **devuelve el dinero** (por
defecto, el mismo con el que se pagó). El reintegro de cada línea es una parte proporcional de lo
que esa línea cobró de verdad, con los descuentos y promociones ya aplicados:
se calcula de forma acumulada, así que devolver una línea en varias visitas
reintegra exactamente lo que cobró y nunca más.

- Un **ticket con factura** se devuelve con una **nota de crédito** de la
  misma clase (13 para una Factura C, 8 para una B, 3 para una A, 53 para una
  A con leyenda), al mismo receptor y con la factura como comprobante
  asociado (`CbtesAsoc`, obligatorio para ND/NC según el manual §4.5). Pide
  su propio CAE a WSFE, con el IVA del reintegro discriminado por alícuota,
  y se imprime como cualquier comprobante, con el QR de ARCA y la línea
  "Asociado: Factura C 0001-00000007". Si ARCA la rechaza no se devuelve
  nada (ni stock ni importe) y se muestra el motivo.
- Un **ticket sin factura** se devuelve con una **devolución** no fiscal, un
  ticket "DEVOLUCION · NO VALIDO COMO FACTURA" con la referencia al ticket
  original y el reintegro.

En ambos casos la devolución es una fila propia (`invoices` con `annulsId`,
`sales` con `returnedSaleId`) que apunta línea por línea al ticket devuelto
(`originalLine` en cada ítem), así el ticket original no cambia y lo que le
queda por devolver es siempre lo vendido menos la suma de sus devoluciones;
un cliente puede volver dos veces por el mismo ticket. Cada unidad repuesta
suma al stock con un movimiento "Devolución", los informes restan el
reintegro (facturado o sin factura, medio de pago, unidades y ventas por
producto del día en que se devolvió, sin descontar un ticket) y los totales
de **Comprobantes** ya lo tienen restado. La devolución lleva su clave de
idempotencia como la venta, así que reintentar tras un corte no la registra
dos veces.

### Cambios

Un **cambio** se cobra de una vez: en la devolución, **Cambiar por otros
productos** lleva lo devuelto a la caja, arriba del ticket y con signo
menos, y se escanea lo que el cliente se lleva. El total pasa a decir **A
cobrar** o **A devolver** con la diferencia, y el medio de pago es el de la
diferencia. Al cobrar (con cualquiera de los botones) se registra primero la
devolución (nota de crédito o devolución sin factura, según el ticket
original) y después la venta (factura o ticket, según el botón), así que
salen dos comprobantes, como en cualquier sistema de caja con comprobantes
fiscales: la nota de crédito no puede llevar líneas positivas. Los dos
quedan en el mismo medio de pago, así ese medio se mueve solo por la
diferencia, que es lo que de verdad cambió de manos.

El cambio en curso se guarda en la pestaña (sobrevive a una recarga) con la
clave de idempotencia de su devolución. Antes de mandar la devolución se
guarda también lo que se manda (el reintegro y el medio de pago): si la
respuesta se pierde, el servidor pudo registrarla igual y el ticket ya no
muestra esas unidades, así que la caja vuelve a mandar lo mismo con la misma
clave y el servidor la repite en vez de rechazarla. Desde ahí el cambio no se
puede cancelar hasta que el servidor confirma que no quedó nada registrado ni
pendiente en ARCA con esa clave (y pasaron dos minutos); volver a cobrar
siempre es seguro. Si ARCA rechaza la nota de crédito no se registra nada y
se puede volver a cobrar; si la devolución quedó registrada y la venta no
(factura rechazada, corte), el próximo cobro solo hace la venta, en el mismo
medio de pago. **Terminar sin cambio** deja solo la devolución, para
reintegrarla entera (no mientras la venta pudo haberse registrado).

El cambio se guarda junto con el negocio que lo empezó: otro negocio que
entre en la misma pestaña no lo ve ni cobra con ese reintegro. Antes de
mandar la venta se guarda también su clave de idempotencia. Un error que el
servidor respondió (un CUIT que no valida, una factura rechazada) no deja
nada en camino: se corrige y se vuelve a cobrar. Mientras no hay respuesta, la caja le
pregunta al servidor qué pasó con esa venta: el mismo ticket se puede volver
a cobrar (con la misma clave, el servidor lo repite), pero un ticket editado
después, o vuelto a escanear tras una recarga, tiene otra clave y sería una
segunda venta, así que no se cobra, ni se puede terminar sin cambio. Si la
venta quedó registrada, el cambio solo se puede cerrar (la venta está en
**Últimos tickets** y el ticket en pantalla se vacía); si todavía puede
llegar (15 segundos para un ticket, dos minutos para una factura), la caja
espera.

Al escanear lo que vuelve, la etiqueta de un producto pesado marca el
paquete de esa etiqueta y no otro del mismo artículo: cada paquete tiene su
peso y su precio.

### Devoluciones sin comprobante

Cuando la venta no aparece (no hay ticket y la búsqueda por producto no la
encuentra), un **administrador** puede devolver igual desde **Devolución**
(`F8`) → **Devolver sin comprobante**: escanea lo que trae el cliente (o lo
busca por nombre) y cada producto entra al **precio de hoy** (su precio de
lista, o el importe de la etiqueta de la balanza), que se puede bajar pero no
subir; el servidor lo vuelve a comprobar contra el catálogo. Un cajero ve que
la tiene que hacer un administrador, y tanto el servidor como Convex lo
rechazan si no lo es (el servidor antes de pedirle nada a ARCA).

Por ahora sale solo como **devolución sin factura** (o como la devolución de
un cambio): la nota de crédito está apagada con `UNLINKED_CREDIT_NOTE_ENABLED`
(`src/lib/unlinked-return.ts`) hasta que el contador del negocio confirme que
la RG 4540 la admite para devoluciones. Apagada, la pantalla no la ofrece, un
cambio no la emite y el servidor la rechaza. Lo que sigue describe las dos
formas, para cuando se prenda:

- una **nota de crédito** de la clase del emisor a consumidor final que, sin
  factura que citar, ajusta las ventas de los últimos 90 días: ARCA acepta
  un período (`PeriodoAsoc`) en lugar del comprobante asociado (error 10197
  del manual), y el ticket lo imprime como "Periodo asociado". La RG 4540
  permite citar el período ajustado, pero conviene que el contador del
  negocio confirme que lo acepta para devoluciones;
- una **devolución sin factura**, el ticket "DEVOLUCION" sin ticket original.

Las dos salen con la misma clave de idempotencia: si la respuesta de una se
pierde y se aprieta la otra, el servidor repite (o espera) la que ya salió
en vez de devolver la mercadería dos veces.

En un cambio, lo devuelto sin comprobante sale como nota de crédito si lo
nuevo se factura (de la misma clase y al mismo receptor) y como devolución
sin factura si se cobra con ticket. Las filas llevan `periodoAsoc` (la nota
de crédito) o `returnWithoutTicket` (la devolución), así se listan como
devoluciones, nunca se facturan ni se devuelven, y los informes restan el
reintegro como el de cualquier devolución.

## Facturar un ticket sin factura

Un **ticket sin factura** todavía puede facturarse: desde **Últimos tickets**
(`F4`) o **Comprobantes**, **Facturar** pide la clase y el receptor y emite la
factura por el ticket tal como se cobró (sus líneas y su total no se tocan).
Sirve cuando se apretó el atajo equivocado, cuando el cliente pide la factura
después de pagar o cuando ARCA estaba caído. La venta ya descontó el stock,
así que la factura no lo mueve; en los listados y los informes ocupa el lugar
del ticket (que sale de "sin factura" y entra en "facturado", en el día de la
factura) y sus devoluciones pasan a ser notas de crédito. Un ticket con una
devolución ya registrada no se factura.

Es también lo que pasa cuando una factura **queda sin respuesta de ARCA** (no
se pudo llegar a ARCA, o se cortó la conexión después de pedir el CAE y ni
siquiera `FECompConsultar` pudo decir si se autorizó): el carrito se guarda
como ticket con la marca **Factura pendiente**, el cliente se va con ese
ticket y la caja queda libre. Los tickets pendientes no se bloquean entre sí
ni bloquean la venta siguiente: mientras ARCA siga caído cada factura nueva
queda pendiente igual, y después se reintentan de a una, en cualquier orden
(un comprobante encontrado en ARCA solo se toma como propio si ninguna otra
venta lo tiene registrado).
**Reintentar factura** repite exactamente ese pedido (misma clase y receptor)
bajo la misma operación, que recuerda el número de comprobante solicitado:
primero se consulta a ARCA por ese comprobante y solo si no existe se emite uno
nuevo, así una venta nunca termina con dos facturas. Como el ticket guardado no
se puede editar y sobrevive a una recarga, el reintento siempre coincide con lo
que ARCA pudo haber autorizado.

## Informes

En **Informes** podés usar los atajos (hoy, ayer, 7 o 30 días, este mes, el
anterior o este año) o ingresar dos fechas a mano. Con **Elegir mes** cambiás
de año con las flechas y tocás un mes para ver el período completo. El mes
en curso llega hasta hoy. El rango queda en la URL, por ejemplo
`/reports?from=2026-09-01&to=2026-09-30`.

Para ese período se muestran las ventas cobradas (facturado y sin
factura), tickets, ticket promedio, unidades y descuentos, cada uno con la
variación contra el período anterior de igual duración; las ventas por día
(por mes si el rango pasa los tres meses), por hora y por día de la semana;
el reparto por medio de pago; el ranking de productos por importe o por
unidades, con el stock y los días de stock al ritmo del período; y los
productos con stock que no se vendieron en 30 días. Para un solo día hay
además un **cierre de caja** para la impresora térmica, con los totales por
medio de pago para contar la caja.

Para eso la caja pregunta el **medio de pago** de cada ticket (efectivo por
defecto; débito, crédito, transferencia/QR u otro) y lo guarda junto a la
factura o la venta. ARCA no lo ve.

Los informes no leen los comprobantes uno por uno: una consulta a Convex no
puede recorrer más que unos miles de documentos, y un mes de supermercado
los supera. Cada factura aprobada y cada venta sin factura, en la misma
transacción que la registra, suma sus números a dos tablas de acumulados
(`dailyTotals`, una fila por día de la caja, y `productSales`, una fila por
producto y por día y por mes), y los informes leen esas filas. El día se
calcula con el huso horario de la caja, que el navegador manda con cada
ticket (`utcOffsetMinutes`), no con el del servidor. La lógica pura está en
`@arca-sdk/core/analytics` y la escritura en `convex/analytics.ts`; los
comprobantes siguen siendo la fuente de verdad.

Los comprobantes anteriores a que existieran los acumulados se cargan desde
la CLI, con el huso de la caja (-180 para Argentina):

```sh
npx convex run analytics:backfill '{"utcOffsetMinutes": -180}'
```

Recorre facturas y ventas de a unos pocos tickets por transacción, que se
reprograma sola hasta terminar. Cada fila se cuenta una sola vez: la caja marca con `rolledUpAt` cada comprobante que
registra, y el backfill solo visita las filas sin la marca y las marca al
sumarlas, así que correrlo de nuevo no duplica nada.

## Importar el catálogo de otro sistema

**Catálogo → Importar del sistema anterior** acepta el `ARTICULOS.DBF` de un
punto de venta anterior (tabla Visual FoxPro). El archivo se lee en el
navegador (`src/lib/dbf.ts` + `src/lib/legacy-catalog.ts`) y se envía a
Convex en lotes de 500 (`products.importProducts`). Se importan código de
barras, nombre largo, precio de venta, alícuota de IVA y, opcionalmente, el
stock; las filas borradas se omiten y un código repetido conserva su fila
modificada más recientemente. Un código ya existente actualiza nombre, precio
e IVA y conserva promoción y stock, así que repetir la importación no
duplica; un descuento anterior (guardado en el producto) que ya no queda
por debajo del precio de lista nuevo se quita, y la importación lo informa.
El contenido neto se lee del nombre largo (ver abajo) en los productos
nuevos y en los que todavía no lo tienen.

## Promociones

Todos los descuentos se cargan en **Promociones**; el producto no lleva
descuento propio. Una promoción es una regla —porcentaje, precio de oferta,
NxM o precio por cantidad— y los productos que la llevan: al crearla queda
seleccionada y se le suman productos **escaneándolos** (o buscándolos por
nombre), uno tras otro, con el cursor fijo en el campo de código. Cada
producto pertenece a **una sola promoción** (`products.promotionId`), así
que nunca hay que resolver cuál se cobra: el editor del producto muestra
una, el ticket nombra una y la etiqueta de góndola puede imprimirla. Un
producto que ya está en otra promo no se mueve sin preguntar: la página
dice en cuál está y ofrece moverlo. Cambiar el pack de $16.000 a $17.000 es
editar una sola promoción. En **Catálogo** cada producto muestra su
promoción y permite cambiarla por otra existente (o sacarlo); una promoción
solo se crea desde su página.

Un precio de oferta o un pack se compara con el precio de lista de cada
producto: al sumar el producto, al guardarlo con la promo desde el catálogo
y al editar la regla de una promo con productos, el caso que no queda por
debajo se rechaza con el nombre del producto. Si el precio cambia después
por una importación, la caja saltea la promo mientras no sea un descuento y
la página de promociones marca el producto. Eliminar una promoción saca a
sus productos de ella (de a 1000 por llamada), que vuelven a precio de
lista. Las líneas grabadas en cada factura o venta copian el descuento tal
como se cobró y el id de la promoción, así el historial no cambia si la
promoción se edita o se elimina.

El descuento global del ticket (por ejemplo, por pago en efectivo) tiene dos
llaves, una en cada lado:

- **En la promoción**, "Aplica desc. global: No" lo deja afuera de las
  unidades que la promo descuenta. Las que no alcanza lo reciben igual: una
  sola unidad de un "2 x $18.000" paga lista y se lleva el descuento global;
  con tres, el pack no lo lleva y la tercera sí.
- **En el producto** (Catálogo), "Aplica desc. global: No" lo deja afuera de
  todas sus unidades, tenga promo o no (aunque la promo diga "Sí"): para los
  productos de margen chico. La lista del Catálogo la muestra en su propia
  columna, "Desc. global"; la de la promo va debajo de la promo. En
  Promociones, la lista de productos de cada promo señala los que la tienen
  en "No".

Cada línea grabada guarda las dos (`globalDiscountApplies` y
`promotionGlobalDiscountApplies`), así el ticket reconstruye cuánto de la
línea alcanzó el descuento global; en las ventas de antes de separarlas,
`globalDiscountApplies: false` sigue queriendo decir la línea entera.

Los esquemas anteriores (una promoción que apuntaba a una etiqueta o a un
código; antes, `discount` y `globalDiscountApplies` en el producto) se
convierten con el botón "Convertir al esquema actual" de la página de
promociones, que la muestra arriba, como aviso, mientras quede una promoción
con destino anterior (hasta convertirla, sus productos se cobran a precio de
lista). La conversión asigna a cada producto la promoción que le tocaba con
la prioridad de entonces (la de su código, si no su descuento propio
convertido en una promo con su nombre, si no la de la primera de sus
etiquetas con promo), limpia los campos viejos y recorre el catálogo de a
500; se puede repetir sin efecto. El `globalDiscountApplies` del producto
queda en el producto como su llave (el catálogo puede haberlo guardado
después); si tenía descuento propio, además se copia a la promo en la que se
convierte, así la caja cobra lo mismo que antes de convertir.

## Contenido neto y precio por unidad

Un producto puede llevar su **contenido**: un peso, un volumen o una cantidad
de unidades ("500 g", "1,5 kg", "900 ml", "2,25 L", "12 u"; también `gr`,
`cc`, `cm3`, `lt`, `unidades`…, con o sin espacio). Se guarda en Convex
normalizado a gramos, mililitros o unidades (`netContent`) y solo es
informativo: el catálogo y las etiquetas de góndola muestran el contenido y
el precio por kilo, por litro o por unidad, para comparar envases. En el
formulario el campo se completa solo con lo que dice el nombre ("Yerba mate
1kg", "Aceite 900 ml", "Cerveza 6x473ml" suma el pack, "Queso cremoso x kg"
es un kilo, "Huevos x12" son doce unidades) mientras no se escriba a mano;
un contenido cargado a mano nunca se pisa. El parser, el detector y el
formato viven en `@arca-sdk/core/format` (`parseNetContent`,
`detectNetContent`, `formatNetContent`) y el precio por unidad de referencia
en `@arca-sdk/core/invoice` (`pricePerReferenceUnitCents`). Las filas
guardadas antes con `weightGrams` se leen como gramos hasta que se vuelven a
guardar.

## Etiquetas de góndola

**Etiquetas** arma hojas A4 (comunes o autoadhesivas de 65, 40 o 24, u
otra medida: el cajero escribe el ancho y el alto de la etiqueta en mm y la
página arma la grilla con las que entran en la hoja, centrada y a por lo
menos 5 mm del borde para que la impresora no corte nada; la medida queda guardada en el
navegador) con el nombre, el precio final (lo más grande de la etiqueta: ocupa todo el lugar
que dejan las demás líneas), el precio sin impuestos, un código de barras
chico y, si hay contenido cargado, el contenido y el precio por kilo, litro o
unidad. La lista sale ordenada del producto **modificado
más recientemente** al más antiguo y se acota a un período: pendientes de
imprimir (por defecto), hoy, últimos 7 o 30 días, desde una fecha o todo el
catálogo; la búsqueda respeta el período elegido. Cuenta como modificación
un cambio en lo que la etiqueta imprime (nombre, precio, alícuota o contenido):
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

Para cambiar la configuración de la balanza (por ejemplo, pasar a un importe
de 6 dígitos) sin reimprimir las etiquetas que ya están en góndola, la
plantilla vieja y la nueva tienen que convivir un tiempo. El botón **Migrar**
de cada plantilla guardada pide la nueva y comprueba que ninguna etiqueta
pueda leerse con las dos plantillas dando otro artículo u otro importe: eso
pasa siempre que las dos tengan un dígito fijo distinto en la misma posición
(`200PPPIIII00` y `22PPPIIIIIII`), y nunca cuando comparten la cabecera y
solo cambia el ancho de un campo (`200PPPIIII00` y `200PPPIIIIII`: la
etiqueta de $1.234 se leería como $123.400). Si son compatibles, la nueva
plantilla se guarda en el momento (mutación `migrateScaleTemplate`, que
repite la comprobación) debajo de la vieja, con la cabecera del catálogo
heredada de ella (`catalogPrefix`), así el PLU 209 sigue siendo el artículo
`200209` con las dos, y apuntando a la que reemplaza (`replaces`). Mientras
las dos estén cargadas son una migración en curso: ninguna se puede volver a
migrar, y las filas lo indican; cuando no queden etiquetas viejas se quita la
plantilla anterior. Si chocan solo entre ellas, la nueva puede reemplazar a
la vieja reimprimiendo todas sus etiquetas; si chocan con otra plantilla
activa, no se acepta. Un cambio en la cantidad de dígitos del PLU tampoco se
migra, porque cambiaría los códigos con los que está cargado el catálogo. La
lista de plantillas también avisa cuando dos de las cargadas se confunden
(gana la que está más arriba).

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

## Tienda online

Cada negocio puede abrir una tienda en `/store/<dirección>`. Los compradores
recorren el catálogo, buscan, arman el carrito y pagan con Mercado Pago sin
crear una cuenta. El formulario pide nombre, email y teléfono. Por ahora
solo se ofrece retiro. El negocio indica cómo y cuándo retirar el pedido.

- **Configuración.** En **Tienda** (`/online-store`), un administrador
  elige el nombre, la dirección, el dominio opcional, las instrucciones de
  retiro y los productos que se muestran. Puede publicar todo el catálogo
  con precio o solo los productos que marque. También configura la cuenta
  de Mercado Pago y abre o cierra la tienda. Todos los cajeros ven los
  pedidos en vivo.
- **Catálogo.** Si hay una tienda, el formulario de carga suma la opción
  «Publicado en la tienda» y una imagen. Al guardar se sube la imagen
  con el identificador del producto. Desde el lápiz de la fila se pueden
  editar la descripción y la imagen. Los artículos de balanza sin precio
  no se pueden publicar.
- **Precios.** El carrito y el servidor calculan el total como en la caja
  (`storeCartTotals` en `src/lib/store.ts`). Las unidades de una misma
  promoción se suman entre productos. No hay descuento global online.
  `storeServer.createOrder` vuelve a leer cada producto, rechaza los que
  ya no están publicados o no tienen stock y guarda el importe de cada
  línea. El total que manda el navegador solo se usa para detectar cambios.
- **Reserva de stock.** El servidor comprueba el total que vio el comprador
  y reserva durante 30 minutos las unidades con stock controlado. La tienda
  muestra el stock físico menos las reservas. En el Catálogo se ve cuántas
  unidades están reservadas. La caja conserva su política de stock. Al
  registrar un pago se comprueba la disponibilidad otra vez, sin usar las
  reservas de otros pedidos. Si la caja vendió la última unidad o un pago
  tardío llega sin stock, el cobro queda en **Cobros para revisar** para
  devolverlo. Al vencer el plazo se bloquean los nuevos intentos de pago.
  Si quedó un checkout abierto, la tienda mantiene la reserva hasta confirmar
  el resultado con Mercado Pago. Mientras tanto, el pedido figura en
  **Cobros para revisar**. Solo las ventas y devoluciones mueven el stock
  físico y su historial.
- **Pago con Checkout Pro.** Usamos la
  [API de Orders](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/create-order).
  El carrito guarda el token privado del pedido en la pestaña antes de
  enviarlo. Si se pierde la respuesta, el carrito puede recuperar el pedido
  con ese token. La página del pedido reemplaza el formulario en el historial
  y desde ahí abre Mercado Pago. Si falla la apertura, se puede reintentar
  sin repetir la reserva. La URL de pago nunca se entrega desde una consulta
  pública. Cada reintento verifica el checkout anterior en Mercado Pago y
  solo abre otro si terminó sin cobrar. La vigencia se limita al tiempo de
  la reserva y se excluyen los cupones de pago en efectivo diferido.
- **Confirmación.** El webhook firmado, el regreso del comprador y los
  controles programados en Convex consultan `GET /v1/orders/{id}`. Se
  verifica el negocio, el checkout emitido y el pedido indicado por
  `external_reference`. Solo se registra la venta cuando Mercado Pago
  confirma la orden completa en pesos por el total exacto, aunque el
  comprador haya usado dos medios de pago. Nunca se suman cobros de
  checkouts independientes. Un pago en proceso, una devolución parcial o
  un monto que no coincide bloquean otro intento de pago.
- **Venta.** `storeServer.recordCheckout` registra una sola venta sin
  factura con `storeOrderId` y medio de pago `other` en la misma transacción
  que descuenta stock y actualiza Informes. El ticket se puede facturar
  después desde Comprobantes. Un segundo cobro va a **Cobros para revisar**.
  Los pedidos sin pagar vencen a los 30 minutos. Cada pedido tiene una
  tarea de vencimiento y un control horario cubre interrupciones.
- **Pedidos.** Desde **Tienda** se pueden copiar o compartir por WhatsApp
  los enlaces de los pedidos pendientes, actualizar un pago y marcar un
  pedido pagado como entregado. WhatsApp abre el mensaje para que el operador
  elija el contacto y lo envíe. El enlace privado permite ver el pedido
  sin iniciar sesión. Compartilo solo con el comprador. Un administrador
  puede cancelar un pedido sin pagar o registrar efectivo o transferencia
  ya recibidos. Primero se cierra el checkout en Mercado Pago. Si el
  comprador pagó mientras tanto, se conserva ese pago y no se registra
  otro ticket.
- **Devoluciones.** Un administrador puede devolver el pago completo o
  un cobro adicional desde la lista. Convex registra la solicitud y la
  ejecuta en segundo plano con una clave de idempotencia por intento.
  Si se pierde la respuesta, consulta el pago antes de reintentar. Una
  vez aceptada la solicitud, solo vuelve a consultar su estado. Si no
  llega la confirmación, **Retomar devolución** sigue la misma solicitud.
  El pedido muestra el resultado al comprador. El reembolso completo de
  la venta registra una devolución del saldo restante y ajusta Informes.
  Solo se repone stock si el administrador lo pidió. Un contracargo
  requiere revisión salvo que todas las transacciones confirmen el débito
  total. Los cobros adicionales no afectan el ticket original. Una
  devolución parcial o una venta ya devuelta en parte se revisan en
  Mercado Pago y Comprobantes. Si ya hay factura, corresponde emitir una
  nota de crédito desde Comprobantes.
- **Credenciales.** El servidor web valida la cuenta contra `/users/me`
  y cifra las credenciales por negocio y propósito antes de enviarlas
  a Convex. El servidor y las acciones de Convex usan `STORE_SERVER_SECRET`
  para derivar claves separadas para la autorización del carrito y para
  el cifrado de Mercado Pago. La clave de ARCA queda solo en el servidor
  web. La creación de reservas tiene un límite por IP y tienda.
- **Imágenes**: van a Vercel Blob directo desde el navegador, achicadas a
  1200 px en WebP, con un token que emite `/api/product-images/upload` solo
  para un usuario del negocio y bajo `products/<orgId>/`. Al reemplazar una
  imagen se borra la anterior. Conviene un Blob store distinto para
  producción y para desarrollo (Vercel conecta cada store a los entornos
  que se elijan).

### Dominio propio

Una tienda puede tener su dominio (`mitienda.com`): el mismo deployment que
sirve pos.sur.uno la sirve en la raíz de ese dominio, sin `/store/<dirección>`.

1. En **Tienda**, un administrador carga el dominio (se guarda sin
   `https://` ni `www.`, y no puede ser el de otra tienda ni uno del POS).
2. En Vercel, en el proyecto del POS: **Settings → Domains → Add Domain**.
   Conviene agregar también `www.mitienda.com` redirigido al dominio raíz.
3. En el DNS del dominio, lo que indique Vercel: un registro `A` a
   `76.76.21.21` (o el valor de la tarjeta del dominio) para el dominio raíz,
   o un `CNAME` al valor propio del proyecto para un subdominio. Vercel emite
   el certificado HTTPS al verificarlo.

El host determina si se sirve el POS o el dominio de una tienda
(`src/lib/storefront-host.ts`). El POS usa los hosts de `POS_HOSTNAMES`
(pos.sur.uno), las URLs de Vercel (`*.vercel.app`), las de Tailscale
(`*.ts.net`) y localhost. Si el POS suma un dominio de producción, agregalo
a `POS_HOSTNAMES`.

En el dominio de una tienda, el router lee `/product/x` como
`/store/<dominio>/product/x` y escribe los enlaces sin el prefijo.
Convex busca la tienda por dirección o por dominio. No se reescriben
`/api/…` ni `/version`. El webhook de Mercado Pago llega directo a
Convex. Clerk y las rutas internas del POS quedan fuera de este dominio.

La dirección `/store/<dirección>` en pos.sur.uno sigue funcionando aunque
el dominio propio todavía no esté listo. El carrito se guarda por separado
en cada dominio y los productos declaran como canónica la URL propia.

El link de un pedido hecho en el dominio (al que vuelve Mercado Pago) es
`mitienda.com/order/<id>?token=…`, y la página del pedido no depende de la
tienda: si el dominio cambia, esos links siguen abriendo mientras el
dominio viejo apunte al proyecto en Vercel.

Para probarlo en local, cargar el dominio `tienda.localhost` y abrir
`http://tienda.localhost:<PORT>/`: los navegadores resuelven `*.localhost` a
la máquina y Vite acepta esos hosts.

### Configurar Mercado Pago

1. Configurá el mismo `STORE_SERVER_SECRET` en el servidor web y en
   Convex (ver Setup). Usá un valor aleatorio diferente por ambiente.
   Cambiarlo requiere volver a cargar las credenciales de cada negocio.
2. Guardá la tienda **cerrada** en `/online-store`. El formulario muestra
   la URL de esta tienda en Convex,
   `https://<deployment>.convex.site/webhooks/mercadopago?store=<id>`.
3. En Mercado Pago, en **Tus integraciones → Webhooks**, elegí el ambiente
   de la cuenta, pegá esa URL y seleccioná **Order (Mercado Pago)**. Guardá
   la configuración y copiá la clave secreta que se genera.
   [Instrucciones de Mercado Pago](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro-orders/notifications).
4. En **Tienda**, cargá el access token de la cuenta argentina que cobra y
   la clave secreta del webhook. Abrí la tienda. La cuenta se marca como de
   prueba según la etiqueta `test_user` que devuelve Mercado Pago o el
   prefijo antiguo `TEST-`. El prefijo `APP_USR-` puede aparecer en ambos
   ambientes.
5. Probá con un negocio y credenciales de prueba separados de los reales.
   Las ventas de prueba también afectan el inventario y los informes de
   ese negocio. Usá el email del comprador de prueba. Verificá un rechazo,
   un reintento, una aprobación, la recepción del webhook y que se registre
   un solo ticket. Con Convex local, Mercado Pago no puede enviar el
   webhook a localhost. El regreso del comprador y las tareas programadas
   siguen consultando la orden.

**Cambio desde Preferencias.** Al actualizar, volvé a cargar el token y
la clave de webhooks para habilitar la tienda con Orders. La antigua ruta
`/api/mercadopago/webhook` y las preferencias anteriores ya no procesan
pagos. Los comprobantes históricos se conservan. Si quedaron pruebas con
preferencias abiertas, revisalas en Mercado Pago antes del cambio.
Para cambiar de cuenta, resolvé primero los pedidos pendientes, los cobros
en revisión y las devoluciones en curso. Los cobros de otra cuenta se
consultan y devuelven desde la cuenta que los recibió.

## Setup

1. `npx convex dev` (crea el deployment, escribe `VITE_CONVEX_URL` en
   `.env.local` y regenera `convex/_generated`).
2. En el deployment de Convex:
   `npx convex env set CLERK_FRONTEND_API_URL https://tu-app.clerk.accounts.dev`
3. Completar `.env.local` a partir de `.env.example`: claves de Clerk
   (con la integración de Convex activada) y `CONFIG_ENCRYPTION_KEY`
   (`openssl rand -base64 32`).
4. En Clerk, activar **Organizations** (ver "Negocios").
5. Tienda online (opcional): generar un secreto (`openssl rand -base64 32`)
   y cargarlo igual en `.env.local` y en el deployment
   (`npx convex env set STORE_SERVER_SECRET …`). Seguí los pasos para
   [configurar Mercado Pago](#configurar-mercado-pago). Para las imágenes, conectar
   un Blob store de Vercel al proyecto, que define `BLOB_READ_WRITE_TOKEN`
   (en local, copiarlo a `.env.local`).

## Negocios

Toda fila de Convex pertenece a un negocio, que es una organización de Clerk:
`requireOrg` (`convex/auth.ts`) saca el `orgId` del token verificado, nunca de
un argumento. Con la integración de Convex de Clerk el token es el de la
sesión, que trae la organización activa en el claim `o.id`; también se lee
`org_id`, el nombre que tendría con una plantilla JWT.

En el dashboard de Clerk:

- **Organizations** activado, con membresía opcional (la aplicación es la que
  exige un negocio: `_authed` manda a `/business` a la sesión que no tiene
  uno activo).
- Límite de organizaciones que puede crear un usuario: **1**. Puede
  pertenecer a varios equipos con la misma cuenta.

Para cambiar de negocio, usá el selector junto a tu foto de perfil en
las pantallas de administración.
También podés hacerlo desde **Equipo → Cambiar de organización** si
administrás el equipo actual.

`/business` revisa los ingresos pendientes al iniciar sesión sin un
negocio activo. Si la persona pertenece a un solo negocio, entra
directamente. Si pertenece a varios, elige en la lista de Clerk. Quien
todavía no pertenece a ninguno puede crear el suyo o tocar **Ya me agregaron**
para volver a consultar sin cerrar sesión.

### Equipo

Quien crea el negocio es su administrador (`org:admin` en Clerk). Desde
**Equipo** (`/members`) puede agregar cajeros como `org:member` con el email
de su cuenta de Google. Si Clerk ya tiene la dirección verificada, la persona
entra al equipo en el momento. En caso contrario, la dirección queda en
`privateMetadata.pendingMembers` de la organización hasta que la persona
inicie sesión con ese email verificado o el administrador la quite. No se
envía ningún correo. Los cambios de rol y las bajas de integrantes se hacen
en el perfil de la organización de Clerk.

Si Clerk no confirma el alta, **Equipo** muestra el ingreso automático
pausado. Revisá primero la lista de miembros. Si la persona sigue sin acceso,
quitá el pendiente y volvé a agregarla. Quitar el pendiente no cancela un
alta en curso ni elimina una membresía existente.

Todos venden, facturan y editan el catálogo. Solo un
administrador guarda los datos de ARCA (`requireAdminOrgId` en
`config.saveConfig`) y ve **Equipo**. La impresora, las teclas de rubro y las
plantillas de balanza de **Configuración** son de cualquier cajero, porque se
ajustan en la caja.

Cada venta y cada comprobante guarda en `createdBy` quién lo hizo; es solo
informativo, el dueño de la fila sigue siendo el negocio.

## Suscripción

El plan mensual por negocio cuesta ARS 50.000 (`SUBSCRIPTION_PRICE_ARS`) y lo
cobra [Rebill](https://docs.rebill.com) con tarjeta. La fila del negocio
en `subscriptions` guarda el estado que informa Rebill. El acceso lo decide `subscriptionAccess` (`src/lib/subscription.ts`):

| Estado | Puede vender | Hasta |
|---|---|---|
| Suscripción gratuita (`complimentary`) | sí | hasta que se quite el beneficio |
| Prueba gratis sin tarjeta (`TRIAL_DAYS`, 30 días desde la primera visita) | sí | fin de la prueba |
| Al día | sí | fin del mes pago, más la gracia si se demora la renovación |
| Falló una renovación | sí | `GRACE_DAYS` (10) después del último día pago |
| Cancelada | sí | el último día que ya estaba pago |
| Prueba terminada, gracia vencida o cancelada sin días pagos | no | |

Si falla el primer cobro, el negocio conserva los días de prueba que le quedan.
La gracia de 10 días solo corre desde el fin de un período pago. Un estado
desconocido de Rebill queda en el log y se trata como un cobro fallido.

Cuando vence la suscripción, la caja ofrece renovar el plan o ir a
**Comprobantes**. Las devoluciones, las notas de crédito, los informes y el
catálogo siguen disponibles. Mientras se carga el estado, la caja sigue visible.

Convex controla la suscripción en `sales.recordSale` y, antes de pedir una
autorización nueva a ARCA, en `invoices.noteOperationAttempt`. Facturar un
ticket anterior o reintentar una factura rechazada requiere una suscripción
vigente. Se puede recuperar una venta ya registrada, consultar una factura
aprobada y terminar de guardar una operación enviada a ARCA aunque el plan
haya vencido. Para reintentar una factura sin respuesta con el plan vencido,
deben coincidir el punto de venta, el tipo y el número del comprobante original.
`invoices.recordInvoice` siempre puede registrar la respuesta.

El administrador abre **Suscripción** para pagar, cambiar la tarjeta o dar
de baja el plan. El enlace de pago se abre en otra pestaña o, en la app de
escritorio, en el navegador del sistema. La pantalla se actualiza cuando
Convex verifica el pago con Rebill.

1. Cuando un administrador llama a `billing.createCheckout`, Convex crea en
   Rebill un link de pago del plan y lo guarda para identificar al negocio
   antes de abrir el checkout.
2. Si está definida `APP_URL`, los enlaces nuevos usan la
   [redirección de Rebill](https://docs.rebill.com/api/reference/payment-links)
   tanto al aprobar como al rechazar el pago. El navegador visita
   `GET <CONVEX_SITE_URL>/billing/return` con un token aleatorio del enlace.
   Convex programa la verificación y redirige a `<APP_URL>/billing/return`
   sin incluir el token ni datos del negocio. Esa página no pide sesión.
3. En paralelo, Rebill avisa a `POST <CONVEX_SITE_URL>/webhooks/rebill`.
   Se verifica la firma (`x-rebill-signature`, HMAC-SHA256 del cuerpo tal como
   llegó), se descarta el aviso repetido por su `logId` y se responde enseguida.
   Esto también cubre las renovaciones y los pagos de quienes cierran la pestaña.
4. En ambos casos, `billing.syncSubscription` consulta a Rebill y compara `updatedAt` para
   descartar respuestas viejas. Si dos consultas tienen la misma fecha,
   conserva el período pago más largo y respeta una cancelación definitiva.
5. La consulta `billing.status` refleja el nuevo estado del negocio en cuanto
   se actualiza la fila.

El retorno solo permite pedir una consulta del checkout abierto. La URL no
acredita el pago. Como Rebill no permite buscar por enlace, Convex revisa
hasta tres páginas de 50 pagos recientes y procesa solo los que coinciden
con la referencia guardada. Si el enlace sigue abierto, repite la búsqueda
una vez a los diez segundos. Recargar la página en ese intervalo no inicia
otra búsqueda. Cuando se confirma el pago, el token deja de funcionar.

El cron diario recorre por separado los enlaces cerrados por una suscripción
gratuita, los avisos pendientes y los negocios en páginas de 50.
Programa cada consulta o limpieza con un segundo de separación
y retoma los reintentos agotados. Si hay links abiertos, hace una sola búsqueda
paginada de [pagos del plan](https://docs.rebill.com/api/reference/payments#list-payments)
desde el link abierto más antiguo. Avanza el `offset` por la cantidad de
registros recibidos mientras `pagination.hasNextPage` sea verdadero. Filtra los
estados al recibir cada página para que una devolución entre consultas no
desplace los pagos siguientes.

Si falta `payment.created`, tanto un aviso de suscripción como esa búsqueda
pueden recuperar la asociación. El primer intento del checkout identifica el
link y la suscripción. Los links nuevos llevan una [referencia aleatoria](https://docs.rebill.com/products/checkout-landing#custom-metadata)
en `posCheckout` que debe coincidir con la guardada. Para links anteriores se
requiere el `paymentLinkId` en los metadatos del pago. El POS verifica el
importe en ARS y el plan. Si el primer intento falla, conserva la asociación
para reconocer los reintentos y las suscripciones duplicadas. Solo un pago
aprobado acredita días de uso. Sin coincidencia exacta, el POS no asigna el
pago por nombre, correo ni datos de tarjeta.

Cada pago aprobado cubre un mes calendario desde la fecha del pago en Argentina.
Mover el próximo débito en Rebill no cambia ese plazo. Al cancelar, Rebill corta
los cobros en el acto y el POS respeta los días pagos (`paidThrough`).

Si Rebill informa una segunda suscripción, solo un pago confirmado por el link
vigente puede reemplazar la anterior impaga. Antes de cancelar una duplicada
del mismo link, el POS revisa si ya se cobró y vuelve a intentar la limpieza
si el pago sigue en curso. Una vez elegida la suscripción paga, cancela la
otra y borra el link. Una cancelación ya iniciada impide volver a elegir esa
suscripción aunque se pierda la respuesta de Rebill.

Si Rebill ya aprobó dos cobros, el POS no devuelve el
segundo automáticamente. Revisá ambos pagos en Rebill y gestioná la devolución
que corresponda.

### Dar acceso gratuito a un negocio

Solo quien tenga acceso al proyecto de Convex puede ejecutar la función
interna `billing:setComplimentary`. El beneficio cubre a todo el equipo del
negocio. En **Suscripción** aparece **Suscripción gratuita**, sin vencimiento
ni botones de pago.

1. En Clerk, abrí la organización y copiá su ID (`org_…`). El negocio debe
   haber entrado al POS al menos una vez para tener una fila en `subscriptions`.
2. Si el plan está activo o impago, cancelalo primero y esperá a que Convex
   registre la baja. El comando rechaza esos estados para evitar que sigan
   los débitos. Durante la prueba gratis podés usarlo directamente.
3. Desde `apps/pos`, reemplazá `org_REEMPLAZAR` por el ID de producción.
   Para probar en desarrollo, omití `--prod` y usá el ID de ese entorno.

```sh
pnpm exec convex run --prod billing:setComplimentary '{"orgId":"org_REEMPLAZAR","enabled":true}'
```

El POS deja de ofrecer enlaces de pago y pide a Rebill que borre el que
estuviera abierto. Por cada enlace que cierra así, el cron diario busca pagos
desde que se abrió y cancela las suscripciones que detecte aunque falte el
webhook. La búsqueda continúa al menos un mes desde que Rebill confirma el
borrado y hasta completar una revisión sin casos pendientes. Si había un pago
en curso, revisá en Rebill si llegó a cobrarse para gestionar la devolución.

Para quitar el beneficio, repetí el comando con `"enabled":false`.
Vuelven a regir las fechas originales de la prueba y de los períodos pagos.

### Configurar Rebill

En Rebill (una vez en la organización de sandbox y otra en la productiva, que
no comparten ni ids ni webhooks):

1. **Plans → Create Plan**: mensual, ARS 50000 (pesos enteros, no centavos).
   Dejá el plan sin prueba en Rebill. El POS ya ofrece 30 días sin tarjeta desde la primera visita.
2. **Developer Center → API Keys**: la `sk_` se muestra una sola vez.
3. **Developer Center → Webhooks**: URL `https://<deployment>.convex.site/webhooks/rebill`,
   eventos `payment.created`, `subscription.created`, `subscription.updated` y
   `subscription.renewal_soon`. El secreto `whsec_` se muestra una sola vez.
4. **Settings → Notifications**: los avisos al cliente por cobro rechazado.

En Convex, configurá las variables de `.env.example`. Definí `APP_URL` con la
URL pública del POS una vez publicados el backend y la página de retorno.
Convex provee `CONVEX_SITE_URL` automáticamente. Los enlaces ya creados
conservan su destino original. En desarrollo local dejá `APP_URL` sin definir
porque Rebill rechaza `localhost` y Convex local no es público. En ese caso,
Rebill muestra su propia pantalla. Para probar el webhook y la redirección
usá un deployment público de Convex. En local se puede probar la recuperación sin
webhook con `pnpm exec convex run billing:syncAll` desde `apps/pos` después de
pagar en sandbox. El comando programa el mismo trabajo que el cron diario.

Tarjetas de prueba (vencimiento 01/2099, CVV 123): `4539 1488 0343 6467`
aprueba, `5511 0194 3632 1948` rechaza.

## Comandos

```sh
pnpm dev    # http://localhost:4001
pnpm build
pnpm check
pnpm test   # unit tests del carrito, códigos de barras y catálogo legado (src/lib/*.test.ts)
```
