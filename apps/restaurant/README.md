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
  administra secciones y mesas en **Mesas**, la **Carta**, la **Configuración**
  de ARCA y el **Equipo**, y en cada mesa puede anular líneas, aplicar
  descuentos, cancelar comandas y **cobrar**. En **Historial** puede consultar
  las comandas cobradas o canceladas y emitir o reintentar facturas.
- **Mozo** = miembro (`member` en Clerk). Solo ve **Mesas**: abre mesas, agrega
  ítems (de la carta o creados al vuelo) y pide la cuenta. No puede sacar
  ítems: en este restaurante cada ítem se manda a cocina al cargarlo, así que
  cualquier quita posterior es una *anulación* que hace el cajero y queda
  registrada (quién, cuándo y por qué) — el patrón estándar de los POS
  gastronómicos (Toast, Square, Lightspeed).

Los permisos se aplican en las funciones de Convex y en los server functions
(`requireCashier` / `requireCashierSession`); lo que la UI oculta es solo UX.

## Distribución de mesas

En **Mesas**, tocá el **+** junto a las pestañas para crear una sección.
Usá **⋯** en la pestaña activa para renombrarla o eliminarla. Solo podés
eliminar una sección si todas sus mesas están libres.

Cada sección tiene una grilla de cinco columnas que conserva
los espacios vacíos en todos los dispositivos. El cajero puede tocar **Editar**
y arrastrar una mesa para ver cómo quedarían las posiciones antes de soltarla.
También puede seleccionar una mesa, tocar **Mover** y después el destino.
Para cancelar el movimiento, soltá fuera de la grilla o presioná Escape.

Para cambiar el tamaño, seleccioná una mesa y arrastrá los puntos azules de
los bordes o usá **Ancho** y **Alto**. Cada mesa ocupa entre una y cinco
columnas y entre una y cuatro filas. Solo puede crecer hacia espacios libres.
Si al moverla intercambiás dos mesas, ambas tienen que caber en su destino.
Cada mesa conserva su número y su comanda, independientemente de su tamaño.

Tocá un **+** para agregar una mesa. La nueva mesa queda sin seleccionar
para que puedas seguir agregando otras. Tocá una mesa para seleccionarla,
otra para cambiar la selección o la misma para deseleccionarla. Solo podés
quitar mesas libres. **Deshacer** revierte el último cambio de esta sesión.

Cada cambio se guarda automáticamente en un borrador privado por cajero y
sección. Cuando veas **Borrador guardado**, podés volver al salón con la
flecha y elegir **Retomar borrador** más tarde, incluso en otro dispositivo.
**Descartar cambios** elimina tu borrador después de pedirte confirmación.

Tocá **Listo** para publicar toda la sección en una sola operación. Hasta
entonces, el personal sigue trabajando con la distribución publicada. Si
otra persona cambió la distribución, el editor bloquea la publicación para
que no sobrescribas sus cambios. Si se ocupó una mesa que habías quitado,
tu borrador se conserva y podés corregirlo.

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
- Límite de organizaciones que puede crear un usuario: **1**. Puede
  pertenecer a varios equipos con la misma cuenta.

Para cambiar de restaurante, usá el selector junto a tu foto de perfil.
También podés hacerlo desde **Equipo → Cambiar de organización** si
administrás el equipo actual.

`/select-org` revisa los ingresos pendientes al iniciar sesión sin un
restaurante activo. Si la persona pertenece a un solo restaurante, entra
directamente. Si pertenece a varios, elige en la lista de Clerk. Quien
todavía no pertenece a ninguno puede crear el suyo o tocar **Ya me agregaron**
para volver a consultar sin cerrar sesión.

### Equipo

Quien crea el restaurante es su cajero (`org:admin` en Clerk). Desde
**Equipo** (`/members`) puede agregar mozos como `org:member` con el email
de su cuenta de Google. Si Clerk ya tiene la dirección verificada, la persona
entra al equipo en el momento. En caso contrario, la dirección queda en
`privateMetadata.pendingMembers` de la organización hasta que la persona
inicie sesión con ese email verificado o el cajero la quite. No se
envía ningún correo. Los cambios de rol y las bajas de integrantes se hacen
en el perfil de la organización de Clerk.

Si Clerk no confirma el alta, **Equipo** muestra el ingreso automático
pausado. Revisá primero la lista de miembros. Si la persona sigue sin acceso,
quitá el pendiente y volvé a agregarla. Quitar el pendiente no cancela un
alta en curso ni elimina una membresía existente.

## Comandos

```sh
pnpm dev    # http://localhost:4002
pnpm build
pnpm check
pnpm test   # pruebas de la grilla, distribución de mesas, cobro y facturación
```
