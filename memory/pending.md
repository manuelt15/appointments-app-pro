# Pendientes — Shift App

- **Rollback de 008 (revocación de sesiones, anotado el 2026-12-17).** Una versión anterior a 008 no comprueba la vida absoluta ni la lista `revokedsessions`, y Auth.js renueva el `exp` de la cookie con cada actividad: los tokens ya revocados, y los que no, volverían a valer sin límite fijo mientras el secreto sea el mismo. Por eso volver a una versión anterior a 008 solo se hace publicándola ya con un `AUTH_SECRET` nuevo en Vercel (lo autoriza Manuel; cierra todas las sesiones y corta los intentos OAuth en vuelo), y nunca restaurando un deployment antiguo con el secreto viejo. Preferir siempre revertir con un commit que conserve la comprobación de revocación. No se ha rotado nada. Desplegar 008 también hace que cada usuario vuelva a iniciar sesión una vez (los tokens sin `sid` ya no valen). Si alguien entra con Google o GitHub con una sesión o una cookie vieja en el navegador, el primer intento no abre sesión y vuelve a `/login` (decisión de Manuel, 17/12: no se conserva nada, se falla en cerrado; el callback borra esas cookies y el segundo intento entra normal; la cuenta OAuth puede quedar vinculada en base, sin dar acceso a nadie que no tuviera ya la sesión). Producción necesita `AUTH_URL` definida con origen `https://` (la añade Manuel).

- **Auditoría AUTH del 2026-12-10: no integrar todavía.** [Handover](../tasks/handovers-archive/HANDOVER-2026-12-10-auditoria-auth.md). Repetir `npm test` con el árbol MCP instalado y el build Turbopack con fuentes accesibles. Decisión de Manuel pendiente para `t_fca44dca` (proveedor de correo o retirar el alta por contraseña, con política para cuentas existentes).

- **Revisar el icono en Vercel en el próximo despliegue (anotado el 2026-12-05).** El panel de
  Vercel mostraba el triángulo por defecto: no había `/favicon.ico` (404) y la portada redirige a
  `/login`, así que Vercel no llegaba al `icon.svg`. En `07f2bb7` se añadió `app/favicon.ico`
  (DIB, 16/32/48 px, mismo dibujo que `icon.svg`). Desde `acdd5a7` la portada ya es pública, así que
  la segunda mitad de la hipótesis deja de aplicar. Cada fila de Deployments guarda el icono de su
  despliegue: **al desplegar, mirar que la fila nueva salga con el icono de Shift App.** Si sigue
  el triángulo, la hipótesis era mala.

- **Correo sin verificar, a la espera de Resend (anotado el 2026-12-02).** El alta comprueba que el
  dominio exista y pueda recibir correo (`lib/auth/email-domain.ts`, commit `43e9c5d`), pero **no
  verifica el buzón**: eso exige enviar un token y el repo no tiene proveedor. `lib/schedule/email.ts`
  es el único hueco donde va el proveedor y hoy lanza `EmailProviderNotConfigured`, con
  `isEmailConfigured()` en `false`, así que el envío del cuadrante está desactivado y avisado. La
  cuenta se guarda con `emailVerified: null`, que es la verdad. **Manuel avisa el día que se configure
  Resend**: al cablearlo, el flujo de confirmación se enciende sin tocar nada más y el hallazgo
  `appointments-app-pro-2026-12-01-004` se puede cerrar entero.

- **Borrado de cuenta: desplegado el 2026-11-28, con dos pasos pendientes de Manuel.** Ver
  [handover](../tasks/handovers-archive/HANDOVER-2026-11-28-borrado-de-cuenta.md). Falta (1) pasar
  `scripts/backfill-user-business-id.mjs` en producción, ensayo primero y luego `--apply`, porque la
  cuenta anterior a hoy no tiene `users.businessId` y al borrarse caería en `409 deletion-pending`;
  y (2) mirar en la base, con la URI de producción, que tras un borrado no queda ninguna fila de
  empleado, turno, clave ni usuario.

- **Deudas aceptadas por el gate, ninguna bloqueante.** `/login` no tiene test de cableado del
  `callbackUrl` (si alguien vuelve a pasar el valor crudo, nada se pone rojo); `%252F%252F` no está
  en la suite y solo lo vigila una sonda manual; el hueco de la intercalación clave/candado no tiene
  test; el aviso de la pantalla huérfana parpadea mientras carga y, si el `GET` falla, se queda; y
  `/..//evil.example` se acepta como ruta interna aunque normaliza el path a `//…`.

- **Auditoría del 2026-11-24 cerrada el 2026-11-25, en producción.** Ver
  [handover](../tasks/handovers-archive/HANDOVER-2026-11-25-auditoria-y-privacidad.md). Seis commits en
  `main` por el PR #1 (`e83525e`), desplegado: correo sin distinguir mayúsculas en alta y acceso,
  `lastUsedAt` solo en escrituras, aviso de privacidad con base jurídica de salud y plazo de cuatro
  años, y purga del registro de jornada por cron diario. `CRON_SECRET` puesto en Vercel por Manuel y
  verificado (401 sin cabecera, antes 500). Con esto quedan **cerradas las decisiones de privacidad,
  retención y aviso** que arrastraba la auditoría del 10/11.

- **Lo primero al abrir la próxima sesión:** mirar el log del primer arranque en producción y
  confirmar si el índice `users_email_unique` se creó o avisó de duplicados históricos. Si avisó, hay
  que limpiar los duplicados antes de crearlo.

- **Migración `scripts/lowercase-shift-employee-ids.mjs`:** preparada con ensayo por defecto, sin
  ejecutar. Decisión de Manuel.

- **Límite de intentos en el login** (`t_a415f600`) y **filtros de lectura sin canonicalizar**
  (`t_5a0cc203`): aplazados el 2026-11-25. El segundo hace que un GET con el id en mayúsculas
  devuelva 0 filas.

- **Throttle de `lastUsedAt` no atómico** (`appointments-2026-11-25-003`, BAJA): veinte POST
  concurrentes escriben veinte veces. Es contabilidad, no permisos.

- **Autenticación beta intencionada (appointments-2026-11-07-014):** por decisión de Manuel, se mantiene NextAuth v5 `5.0.0-beta.32`, fijada sin rango en manifest y lockfile. No se migra a v4. Revisar la actualización cuando se publique la versión estable de v5; la fijación evita cambios accidentales de prerelease, no convierte la beta en estable.

- **Internacionalización ES/EN (cerrada el 2026-11-24).** La app entera está traducida, español por
  defecto y selector en la barra. Ver [handover](../tasks/handovers-archive/HANDOVER-2026-11-24-i18n-es-en.md).
  **Queda fuera, y es el siguiente paso:** el PDF del cuadrante, el PDF del historial y el correo del
  cuadrante siguen usando `TYPE_LABELS` de `lib/schedule/week.ts`, que está en inglés. Hay que decidir
  si el PDF sale en el idioma de quien lo descarga o en el del negocio.

## ⛔ Decidido: no reescribir el historial por los emails (2026-12-06)

Los repos públicos `appointments-app-pro` (105 commits con el Gmail, 2 con `manuel@santayanahome.com`)
e `indice` (44 con el Gmail) exponen correos en el historial. No hay secretos: gitleaks sale limpio en
los cuatro repos. Manuel decidió dejar el historial como está en vez de reescribirlo con force-push.
No volver a proponerlo salvo que lo pida él.

- **Límite conocido del PDF del cuadrante (anotado 2026-11-12, sin arreglar a propósito).** El cuadrante es **una sola página**: con la fila en su mínimo entran unas **13 personas** y el resto se descarta en silencio —el PDF parece completo y le falta gente—. Hoy las plantillas son más pequeñas, así que Manuel decidió no tocarlo. Si algún día se usa con plantillas grandes, la solución es **paginar** (página nueva repitiendo la cabecera de días), no encoger la letra. El aviso está también en el código, sobre el bucle de `lib/schedule/pdf.ts`.
