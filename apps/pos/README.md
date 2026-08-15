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
   ticket. Si el código ya está en el ticket **no** se crea otra línea: se
   suma 1 a la cantidad y la línea se mueve al final, para que lo último
   escaneado quede siempre abajo, junto al total.
3. **Facturar** resuelve los precios del lado del servidor contra el catálogo
   en Convex, pide a WSFE el último comprobante autorizado y solicita el CAE
   del siguiente (Factura C a consumidor final). WSFEv1 autoriza totales, no
   líneas: el detalle de items se guarda junto a la factura en Convex y vive
   en el ticket impreso.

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
pnpm dev    # http://localhost:3001
pnpm build
pnpm check
pnpm test   # unit tests de la lógica del carrito (src/lib/cart.test.ts)
```
