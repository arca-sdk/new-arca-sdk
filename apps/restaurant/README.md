# restaurant

Sistema de salón para restaurante: mesas agrupadas en secciones, comandas por
mesa, roles de cajero y mozo, y cobro con factura electrónica opcional vía
`@arca-sdk/core` (WSAA + WSFEv1). Autenticación con Clerk, datos en su propio
deployment de Convex (independiente de `apps/pos` y `apps/web`).

A diferencia de `apps/pos`, acá el "dueño" de los datos no es un usuario sino
una **organización de Clerk** (el restaurante): todo el personal comparte
mesas, carta y facturación a través de su membresía.

## Roles

- **Cajero** = admin de la organización (`org:admin`). Ve y hace todo:
  administra secciones/mesas (**Salón**), la **Carta** y la **Configuración**
  de ARCA, y en cada mesa puede anular líneas, aplicar descuentos, cancelar
  comandas y **cobrar**.
- **Mozo** = miembro (`org:member`). Solo ve **Mesas**: abre mesas, agrega
  ítems (de la carta o creados al vuelo) y pide la cuenta. No puede sacar
  ítems: en este restaurante cada ítem se manda a cocina al cargarlo, así que
  cualquier quita posterior es una *anulación* que hace el cajero y queda
  registrada (quién, cuándo y por qué) — el patrón estándar de los POS
  gastronómicos (Toast, Square, Lightspeed).

Los permisos se aplican en las funciones de Convex y en los server functions
(`requireCashier` / `requireCashierSession`); lo que la UI oculta es solo UX.

## Estados de una mesa

```
Libre ──(abrir mesa)──▶ Ocupada ──(pedir cuenta)──▶ Cuenta pedida
  ▲                        │  ▲                          │
  │                        │  └────(reabrir / agregar)───┘
  │                        └──(cancelar sin cobrar)──▶ Libre
  └────────────(el cajero cobra)◀── Cuenta pedida
```

El estado vive en la tabla (`tables.state`) pero siempre se escribe en la
misma mutación que toca la comanda, así nunca se desincronizan.

## Cobro y factura

Al cobrar, el cajero elige el medio de pago y puede **emitir factura ARCA**
opcionalmente (a veces hace falta, a veces no). La lógica de comprobantes es
la misma de `apps/pos`: Monotributo → Factura C; Responsable Inscripto →
Factura B (o A con CUIT del receptor). Los intentos rechazados también quedan
registrados; la mesa solo se libera si el cobro se concreta.

## Setup

1. `npx convex dev` (crea el deployment, escribe `VITE_CONVEX_URL` en
   `.env.local` y regenera `convex/_generated`).
2. En el deployment de Convex:
   `npx convex env set CLERK_FRONTEND_API_URL https://tu-app.clerk.accounts.dev`
3. En el dashboard de Clerk: habilitar **Organizations** y agregar a la
   plantilla JWT `convex` los claims
   `{"org_id": "{{org.id}}", "org_role": "{{org.role}}"}` (sin esto Convex
   rechaza todo con "Sin organización activa").
4. Completar `.env.local` a partir de `.env.example` (claves de Clerk y
   `CONFIG_ENCRYPTION_KEY`, `openssl rand -base64 32`).
5. El encargado crea la organización al entrar (pantalla "Elegí tu
   restaurante") e invita a los mozos como miembros desde el switcher de
   organización.

## Comandos

```sh
pnpm dev    # http://localhost:4002
pnpm build
pnpm check
pnpm test   # todavía no hay unit tests en la app; pasa con --passWithNoTests
```
