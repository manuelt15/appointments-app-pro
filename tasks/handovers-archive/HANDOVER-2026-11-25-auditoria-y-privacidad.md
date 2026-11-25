# Handover 2026-11-25: auditoría del 24 cerrada, aviso de privacidad y purga a cuatro años

Sesión con Manuel. Se cierra la deuda de los hallazgos del 2026-11-24 y se publica en producción.
Antes de empezar, nada de esto estaba en `main`: todo vivía en una rama de auditoría.

## Qué se hizo

Rama `auditoria/2026-11-26-b`, seis commits, PR #1, merge `e83525e`, desplegado.

| Commit | Qué |
|---|---|
| `de03af9` | El alta guarda el correo en minúsculas, para que el índice único lo cubra |
| `3f8df84` | `lastUsedAt` solo se escribe en escrituras, y como mucho una vez por minuto |
| `19efd8f` | Test del MCP: el id de un empleado no llega a la ruta de empleados |
| `ddf0a3d` | `lib/auth/email.ts` y `lib/auth/credentials.ts`: alta y acceso comparten normalización |
| `ed2d15c` | Aviso de privacidad completo (base jurídica de salud, plazo de cuatro años, proveedores) |
| `73e278f` | Purga del registro de jornada a los cuatro años, con cron diario |

**El correo con mayúsculas.** El alta guardaba `ana@example.com` y el acceso buscaba el correo tal
como lo escribía la persona, así que registrarse como `Ana@Example.COM` dejaba la cuenta sin poder
entrar: el `signIn` automático de `app/register/page.tsx` usa el correo sin tocar. Se arregla en un
solo sitio, `lib/auth/email.ts`, con collation de fuerza 2, que además encuentra las cuentas
antiguas guardadas con mayúsculas sin migrar datos.

**Los cuatro años.** Decisión de Manuel: el turno y el nombre que queda en la ficha anonimizada se
borran **cuatro años después de cada turno**, el plazo del art. 34.9 del Estatuto de los
Trabajadores para el registro de jornada. Lo que ya estaba bien y no se toca: al borrar un empleado,
correo, teléfono, fecha de nacimiento y turnos futuros desaparecen al instante.

## Cómo se verificó

```
npm test                    495 passed, 6 skipped (501)
npx tsc --noEmit            0
npm run lint                0 errores, 1 aviso que ya estaba (_message sin usar)
npx next build              0, Compiled successfully
```

Prueba de mutación, la que decide si un test muerde: quitando la normalización del acceso cae su
test; quitando el `toLowerCase` del alta cae el suyo.

La purga se probó **contra un Mongo real y desechable**, no con mocks: base sembrada con un turno de
hace cinco años, uno reciente y tres fichas.

```
sin cabecera        401
con secreto falso   401
con el secreto      200  {"deletedShifts":1,"deletedEmployees":1}  cutoff 2022-11-25
después             2 turnos; fichas "Viejo" y "Con turnos" (la que no tenía turnos, borrada)
```

En producción, con el `CRON_SECRET` ya puesto por Manuel en Vercel y redeploy hecho:

```
/api/cron/retention   500 "CRON_SECRET is not configured"  ->  401 "Unauthorized"
/login                200
/privacy              200, con el art. 34.9 y los proveedores con nombre
deploy e83525e        success
```

## Qué queda y de quién depende

- **Índice `users_email_unique`**: se crea al conectar. Si hay duplicados históricos, avisa y no lo
  crea. **Lo primero que hay que mirar la próxima sesión: el log del primer arranque en producción.**
- **Migración `scripts/lowercase-shift-employee-ids.mjs`**: preparada con ensayo por defecto, sin
  ejecutar. Decisión de Manuel.
- **Límite de intentos en el login** (`t_a415f600`, tablero `seguridad`): aplazado por Manuel.
- **Filtros de lectura sin canonicalizar** (`t_5a0cc203`): aplazado. Un GET con el id en mayúsculas
  devuelve 0 filas.
- **Throttle de `lastUsedAt` no atómico** (`appointments-2026-11-25-003`, BAJA): veinte POST
  concurrentes escriben veinte veces. Es contabilidad, no permisos.
- PDF del cuadrante y del historial en inglés, y cuadrante de una sola página: siguen como estaban.

## Trampas encontradas

- **El CISO refutó un hallazgo anterior ejecutando el código**: `@auth/core` 1.10 ya hace
  `toLowerCase()` en `callback.js:225`, así que el bypass por OAuth no existía. Se cerró con la
  prueba en contra, no con una explicación.
- **Normalizar en un sitio y no en otro fue una regresión de verdad**: el arreglo del alta, solo, rompía
  el alta. Eso se vio en el diff, no en los tests, porque no había test que cruzara los dos caminos.
- **`gh pr merge` firma con el correo de la cuenta de GitHub**, no con el del repo. Aquí no hizo daño
  (el Gmail es la identidad correcta en repos privados), pero en `toolkit-public` reventó el audit.
