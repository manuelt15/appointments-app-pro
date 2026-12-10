# Handover — auditoría de autenticación, permisos y borrado

Worktree `auditoria/2026-12-10-auth`, base `8785f02`. Sin push, producción ni cambios en el tablero.

- `t_fca44dca`: abierto. No hay proveedor de verificación del buzón. Manuel debe decidir si habilita correo verificado o si cierra temporalmente el alta por contraseña y cómo trata cuentas existentes. No se altera `emailVerified`.
- `t_7626e9d8`: las altas nuevas distinguen el estado «nunca tuvo negocio». Solo este estado permite terminar la supresión sin negocio, también desde el cron. Las huérfanas antiguas no se reclasifican ni se borran a ciegas.
- `t_e2d5ac2f` y `t_eb339da3`: cuota Mongo compartida de 40 por origen y 10 por cuenta cada 15 minutos, con expiración TTL. Solo un hash guardado puede autenticar. Verificar permisos de creación del índice TTL y cabecera de ingreso de Vercel en el entorno autorizado; fuera de Vercel se usa una cuota de origen común.
- `t_9e9e2125`: el navegador declara la aceptación al iniciar OAuth, desde el mismo origen; el servidor firma vigencia y versión y no acepta la cookie anterior. Registra una declaración explícita, no demuestra que la persona leyó el texto.
- `t_23cabef5`: la fila `users` arbitra la reserva y se actualiza en la misma transacción que la inserción. Repetir devuelve la ficha existente. Requiere replica set. No corrige duplicados históricos ni crea un índice único que pudiera bloquear altas por esos duplicados.
- `t_dd7f5b9d`: una continuación OAuth de la misma sesión conserva el sello; el adaptador exige sesión reciente para vincular. La reautenticación de Ajustes ya cierra sesión antes de volver a entrar.

## Verificación y puerta de integración

- `npx next typegen` y `npx tsc --noEmit`: exit 0. Pruebas focalizadas: 71/71, exit 0. La tanda RED tenía seis fallos de las nuevas comprobaciones.
- Mongo de prueba aislado: 3/3, exit 0. Verificados alta concurrente e idempotente, cron del alta incompleta y cuota atómica con TTL.
- `npm test`: exit 1, con los mismos tres `ENOENT` de `mcp/node_modules` en `8785f02` y en el worktree. El árbol copiado tampoco coincide con las versiones declaradas de shadcn y Vitest. No se tocó ningún manifiesto ni lockfile.
- `npm run build`: exit 1, por descarga de fuentes en el sandbox sin red. `npm run build -- --webpack` con las fuentes Geist locales incluidas en Next: exit 0. No equivale al build de Vercel.
- Antes de integrar: revisar autenticación y datos personales de forma independiente, y repetir tests y build con dependencias de ambos lockfiles y un entorno autorizado. No se da el carril por aprobado ni se cierran las tarjetas desde aquí.
