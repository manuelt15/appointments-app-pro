# Handover 2026-12-10: la auditoría de appointments queda sin hallazgos abiertos

## Qué se hizo

Se cerró la auditoría entera del proyecto: los 16 hallazgos del 10/12 y los 9 de
noviembre que seguían vivos. Además se subió el driver de Mongo y se borró código
muerto que había quedado del alta por contraseña.

Cadena de commits, todos en `main`:

| SHA | Qué |
|---|---|
| `58226c1` | Los cuatro bloqueos del ciso: copia cerrada, filtro del listado, proyección delegada |
| `fe95587` | Congela el cierre al corregir `endTime` y cierra el oráculo del listado |
| `7a4820e` | La copia cerrada se busca por el id del documento, no por la grafía de la URL |
| `d3a89aa` | Driver de Mongo a 7.8, cierra el aviso crítico de validación SRV |
| `09c507f` | Declara el override del peer para que `npm ci` instale sin ERESOLVE |
| `f9e3e05` | Retira el limitador del alta por contraseña, que quedó sin uso |
| `6cf2e20` | El filtro del listado canonicaliza el id del empleado |

`HEAD` = `origin/main` = `6cf2e20`. Nada sin pushear.

## Cómo se verificó

- `npx tsc --noEmit` → 0.
- `npm test` → **706 passed | 45 skipped (751)** después de `f9e3e05`; 713 antes de
  borrar el test del limitador.
- `npm run lint` → 0. `npm run build` → 0.
- `npm run test:integration` con réplica local → **45/45** tras `7a4820e`.
- `npm audit --omit=dev` → 0 vulnerabilidades, en la app y en `mcp/`.
- Arrancado en el 3007: `/login` 200, `/api/auth/providers` 200 con solo Google y
  GitHub, `/api/auth/session` 200 con `null`.

## Lo que se arregló de fondo

**El plazo de conservación ya no se puede mover.** Al aceptar un cambio de `endTime`
en un turno cerrado se escribe un `$setOnInsert` en `shiftrecords` con la hora
**original**, dentro de la misma transacción. Antes, una corrección antes de la
primera captura fijaba el plazo a su antojo.

**No se puede borrar un turno con copia cerrada.** El `DELETE` consulta
`shiftrecords` por `shiftId` y responde `pastLocked` (409) aunque la fecha editable
sea futura.

**El listado no delata la baja.** La clave delegada solo distingue `shift` y
`unavailable`, y `unavailable` se traduce a `{ $ne: 'shift' }`. Pedir `vacation` o
`time_off` por separado devolvía 400: era el oráculo que permitía deducir quién
estaba de baja.

**El `shiftId` canónico es `String(current._id)`** en lectura y escritura, para que
un id en mayúsculas encuentre la misma copia.

## Trampas encontradas

- **`npm ci` rompía por el peer.** `@auth/mongodb-adapter@3.11.3` exige
  `mongodb@^6`; subir el driver a 7.8 sin `overrides` deja el despliegue en
  `failure`. Se resuelve con `"overrides": {"@auth/mongodb-adapter": {"mongodb": "$mongodb"}}`.
- **`role="status"` no se mueve.** Moverlo del `div` al `span` de la etiqueta rompe
  la guardia `components/ui/loading-state-aria.test.ts`, que exige un único
  contenedor. Se revirtió. El cronómetro ya estaba resuelto con `aria-hidden`.
- **`String(id)` no vale.** Con el id de la URL en mayúsculas no encontraba la copia
  cerrada. Hay que usar `String(current._id)`.

## Qué queda abierto

- **La revisión jurídica de la política de privacidad.** Los datos del responsable
  ya están puestos; falta que la revise alguien de derecho. `draftTitle` sigue
  diciendo «Falta la revisión jurídica».
- **El despliegue de Vercel no se comprobó uno a uno.** `main` está en `6cf2e20` y
  cada push despliega, pero el estado de cada deployment no se leyó.
- **El registro de auditoría** quedó en 8 `abierto` y 9 `en_f2` para appointments
  antes de la última pasada de cierre de noviembre.

## De quién depende

Nada de esto depende de Salvador: es código propio. La revisión jurídica sí es
externa.
