# Memoria del proyecto

**Shift App**: planificación de turnos de plantilla. Cada empleado tiene su agenda; un turno es
jornada, vacaciones, baja o tiempo libre, y dos turnos de la misma persona no se solapan. Next.js 16
(App Router) + TypeScript, MongoDB con Mongoose 9, NextAuth v5, Tailwind v4 + shadcn/ui, zod 4,
pdf-lib y un servidor MCP para conectar agentes. Tests con vitest.

Reglas de código: `AGENTS.md` (Next: se reescribe al arrancar `next dev`), `CLAUDE.md` (cambios
quirúrgicos, simplicidad) y `DESIGN.md` (interfaz). No se repiten aquí.

Actualizada: 2026-12-06

Baseline enlaces rotos: 0 (2026-12-06)

## Última sesión

- [2026-12-10, auditoría completa](../tasks/handovers-archive/HANDOVER-2026-12-10-auditoria-completa.md)
  — cerrados los 16 hallazgos del día y los 9 de noviembre; driver de Mongo a 7.8 con
  override del peer; `main` en `6cf2e20` y sin nada pendiente de push.

- [2026-12-10, auditoría AUTH](../tasks/handovers-archive/HANDOVER-2026-12-10-auditoria-auth.md)
  — cambios locales; alta por correo sin proveedor y puerta de verificación pendientes.

- [2026-12-06, landing pública y LinkedIn](../tasks/handovers-archive/HANDOVER-2026-12-06-landing-y-linkedin.md)
  — la raíz pasa a ser una landing con vídeo y acciones reales, captura nueva con nombres creíbles
  y tarjeta de previsualización; desplegado y verificado en producción.

- [2026-11-28, borrado de cuenta](../tasks/handovers-archive/HANDOVER-2026-11-28-borrado-de-cuenta.md)
  — de la nada a producción en 40 commits, con dos gates y cinco pasadas de seguridad; queda el
  relleno de `businessId` y la comprobación en la base.

## Cuándo leer qué

- [Pendientes](pending.md) - antes de proponer trabajo: qué está abierto y qué está decidido no tocar.
- [Lecciones](../tasks/lessons.md) - antes de tocar MCP, i18n, pickers ARIA o efectos de React, y detrás de cualquier corrección.
- [Handovers](../tasks/handovers-archive/) - al preguntar por qué algo está así: una nota por sesión productiva.
- [Plan activo](../tasks/todo.md) - al retomar trabajo: handovers en orden y estado del plan.
- [README](../README.md) - producto, variables de entorno, MCP, despliegue y el renombrado pendiente a `shift-app-pro`.
- [DESIGN.md](../DESIGN.md) - antes de escribir interfaz.

## Dónde está cada cosa

- **Autenticación**: `auth.ts` y `auth.config.ts` (NextAuth v5 fijado en `5.0.0-beta.32`), guardia de rutas en `proxy.ts`, credenciales en `lib/auth/`, registro en `app/api/register/route.ts`.
- **MCP**: servidor en `mcp/src/` (`index.ts`, `client.ts`, `config.ts`); `mcp/dist` no se versiona; el `.mcp.json` es local y la clave se genera en Ajustes (`app/api/api-keys/`).
- **Prompt del agente**: `components/settings/agent-prompt.ts` (prosa traducida, JSON y comandos fijos) y `AgentSetupPrompt.tsx`; se pinta en `/settings`.
- **i18n**: `lib/i18n/` con `dictionaries/es.ts` (fuente de claves) y `en.ts` tipado contra él; `t()` en `translate.ts`, `useLocale()` en cliente, `getLocale()` en servidor y `requestLocale()` en rutas. La elección vive en la cookie `locale` (un año) y la escribe `app/api/locale/route.ts`.
- **Tests**: junto al código, `*.test.ts(x)`; `npm test` (vitest, entorno node). Los `*.integration.test.ts` se saltan sin Mongo.
- **Datos**: modelos en `lib/mongodb/models/`; la zona horaria del negocio (`Business.timezone`) manda en todos los cálculos, no la del servidor.
- **Despliegue**: Vercel + MongoDB Atlas, producción en `https://appointments-app-pro.vercel.app`; un push a `main` despliega. Cron de retención en `vercel.json` (`/api/cron/retention`, 03:00, requiere `CRON_SECRET`) y cabeceras de seguridad en `next.config.ts`.
- **Migraciones**: `scripts/lowercase-shift-employee-ids.mjs` (sin ejecutar) y `scripts/revoke-old-keys.mjs`.

## Antes de cerrar

`npx tsc --noEmit`, `npm test`, `npm run build` y `npm run test:integration` (necesita
`MONGODB_TEST_URI` apuntando al Mongo local), con el exit code leído sin tuberías. El build no
puede convivir con `npm run dev`: los dos escriben en `.next`. Y `tsc` antes del build falla en un
clon limpio por `PageProps`/`RouteContext`, que los genera el build.
