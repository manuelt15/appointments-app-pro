# Pendientes — Shift App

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

- **Límite conocido del PDF del cuadrante (anotado 2026-11-12, sin arreglar a propósito).** El cuadrante es **una sola página**: con la fila en su mínimo entran unas **13 personas** y el resto se descarta en silencio —el PDF parece completo y le falta gente—. Hoy las plantillas son más pequeñas, así que Manuel decidió no tocarlo. Si algún día se usa con plantillas grandes, la solución es **paginar** (página nueva repitiendo la cabecera de días), no encoger la letra. El aviso está también en el código, sobre el bucle de `lib/schedule/pdf.ts`.
