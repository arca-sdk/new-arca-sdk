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
   ticket. Si el cliente pide un producto por nombre, escribir parte del
   nombre en el mismo campo: la búsqueda (`@arca-sdk/core/search`) tolera
   acentos faltantes, errores de tipeo, palabras en cualquier orden y
   espacios de menos ("cocacola"); ↑/↓ eligen y Enter agrega. Un código
   exacto siempre gana, así el lector nunca depende de la lista. Si el
   código ya está en el ticket **no** se crea otra línea: se
   suma 1 a la cantidad y la línea se mueve al final, para que lo último
   escaneado quede siempre abajo, junto al total.
3. **Facturar** resuelve los precios del lado del servidor contra el catálogo
   en Convex, pide a WSFE el último comprobante autorizado y solicita el CAE
   del siguiente. WSFEv1 autoriza totales, no líneas: el detalle de items se
   guarda junto a la factura en Convex y vive en el ticket impreso.

## Tipos de comprobante

La **Condición frente al IVA** del emisor (en Configuración) decide qué
comprobante emite la caja:

- **Monotributo** → Factura C (única opción, sin discriminar IVA).
- **Responsable Inscripto / Sociedad** → Factura **B** por defecto (consumidor
  final, con DNI/CUIT opcional) y Factura **A** solo a pedido del cajero, que
  exige el CUIT del receptor y su condición de IVA (RI o variantes de
  Monotributo, según el Anexo de RG 5616).

Los precios del catálogo son finales (IVA incluido). Para A/B el servidor
deriva el neto por alícuota (21%, 10,5%, etc., configurable por producto en el
Catálogo) con redondeo half-even, arma el array `AlicIva` y envía
`ImpNeto`/`ImpIVA`; para C envía el total como neto sin array de IVA, tal como
exige el manual (docs/arca-wsfev1-reference.md §4.4).

## Cobro con Mercado Pago Point

Con una terminal **Point Smart** vinculada, la caja manda el total del ticket
al dispositivo y factura sola cuando el pago se acredita:

1. En **Configuración › Mercado Pago Point** cargar el token de acceso de
   producción de una aplicación de Mercado Pago Developers (se guarda cifrado
   como el certificado de ARCA), buscar las terminales de la cuenta, elegir
   una y **activar el modo PDV** (integrado; después hay que reiniciar la
   terminal). En PDV la terminal ya no acepta importes tipeados a mano: solo
   cobra lo que manda la caja.
2. En **Caja**, **Cobrar con Point** (o **… e imprimir**) envía el total a la
   terminal como una orden de Mercado Pago (`POST /v1/orders`, tipo `point`).
   El cliente elige tarjeta o QR y las cuotas en el dispositivo. Mientras
   tanto el ticket queda congelado en el servidor (líneas ya valuadas, clase y
   receptor) en la tabla `terminalPayments`.
3. Cuando Mercado Pago informa el pago aprobado, la caja emite la factura con
   el mismo `operationId` del ticket (misma idempotencia que **Facturar**), la
   registra con marca, últimos 4 dígitos, cuotas y código de autorización, y
   la imprime si se pidió. Una emisión fallida (WSFE caído, rechazo de ARCA)
   deja el cobro en **Cobros con Point sin terminar** para reintentar.

Cómo se entera la caja del resultado:

- **Webhook** (recomendado): en Mercado Pago Developers › Webhooks registrar
  `https://<deployment>.convex.site/webhooks/mercadopago` para el tema
  *Order (Mercado Pago)* y guardar la clave secreta con
  `npx convex env set MERCADOPAGO_WEBHOOK_SECRET …`. `convex/http.ts` valida
  la firma HMAC (`x-signature`) y actualiza la fila; la caja, suscripta a
  ella, factura al instante.
- **Consulta**: además, mientras el cobro está pendiente, la caja consulta el
  estado cada 5 s (`GET /v1/orders/{id}`), así que sin webhook —por ejemplo
  en desarrollo local— igual funciona, solo unos segundos más lento.

Para probar sin hardware: token de prueba de la aplicación, terminal
`NEWLAND_N950__SBX0000001` y simular el pago con
`POST /v1/orders/{id}/events` (`{"status":"processed","payment_method_type":"credit_card","payment_method_id":"visa"}`).

Los pagos tipeados directamente en la terminal (modo STANDALONE) no pasan por
la caja y no generan factura.

## Setup

1. `npx convex dev` (crea el deployment, escribe `VITE_CONVEX_URL` en
   `.env.local` y regenera `convex/_generated`).
2. En el deployment de Convex:
   `npx convex env set CLERK_FRONTEND_API_URL https://tu-app.clerk.accounts.dev`
3. Completar `.env.local` a partir de `.env.example`: claves de Clerk
   (con una plantilla JWT llamada `convex`) y `CONFIG_ENCRYPTION_KEY`
   (`openssl rand -base64 32`).
4. Opcional, para los webhooks de Mercado Pago Point:
   `npx convex env set MERCADOPAGO_WEBHOOK_SECRET <clave>`.

## Comandos

```sh
pnpm dev    # http://localhost:4001
pnpm build
pnpm check
pnpm test   # unit tests de la lógica del carrito (src/lib/cart.test.ts)
```
