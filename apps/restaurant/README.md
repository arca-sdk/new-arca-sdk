# restaurant

Sistema de salón para restaurante: mesas agrupadas en secciones, comandas por
mesa, roles de cajero y mozo, y cobro con factura electrónica opcional vía
`@arca-sdk/core` (WSAA + WSFEv1). Autenticación con Clerk, datos en su propio
deployment de Convex (independiente de `apps/pos` y `apps/web`).

Como en `apps/pos`, el "dueño" de los datos no es un usuario sino una
**organización de Clerk** (el restaurante): todo el personal comparte mesas,
carta y facturación a través de su membresía (ver "Restaurantes").

## Roles

- **Cajero** = admin de la organización (`admin` en Clerk). Ve y hace todo:
  administra secciones/mesas (**Salón**), la **Carta**, la **Configuración**
  de ARCA y el **Equipo**, y en cada mesa puede anular líneas, aplicar
  descuentos, cancelar comandas y **cobrar**.
- **Mozo** = miembro (`member` en Clerk). Solo ve **Mesas**: abre mesas, agrega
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
3. Completar `.env.local` a partir de `.env.example`: claves de Clerk
   (con la integración de Convex activada) y `CONFIG_ENCRYPTION_KEY`
   (`openssl rand -base64 32`).
4. En Clerk, activar **Organizations** (ver "Restaurantes").

## Restaurantes

Toda fila de Convex pertenece a un restaurante, que es una organización de
Clerk: `requireOrg` (`convex/auth.ts`) saca el `orgId` y el rol del token
verificado, nunca de un argumento. Con la integración de Convex de Clerk el
token es el de la sesión, que trae la organización activa en el claim `o`
(`o.id` y `o.rol`); no hace falta ninguna plantilla JWT.

En el dashboard de Clerk:

- **Organizations** activado, con membresía opcional (la aplicación es la que
  exige un restaurante: `_authed` manda a `/select-org` a la sesión que no
  tiene uno activo).
- Límite de organizaciones que puede crear un usuario: **1**. La aplicación
  no tiene selector de restaurante una vez adentro.

`/select-org` entra solo al restaurante de quien pertenece a uno solo (Clerk
abre cada sesión sin organización activa). A los demás les muestra la lista
de Clerk: a quien no tiene restaurante, sus invitaciones y el formulario para
crear el suyo; a quien aceptó invitaciones de varios (el límite de Clerk es
solo para los que crea), para que elija.

Quien crea el restaurante es su cajero e invita a los mozos desde **Equipo**
(`/members`, el `<OrganizationProfile>` de Clerk), que entran como `member`.

## Comandos

```sh
pnpm dev    # http://localhost:4002
pnpm build
pnpm check
pnpm test   # todavía no hay unit tests en la app; pasa con --passWithNoTests
```
