# 2026-11-28 · Borrado de cuenta, de la nada a producción

## Qué se hizo

El borrado de cuenta no existía. Ahora existe, está desplegado, y pasó por dos gates
independientes cinco veces.

- **Producto**: sección al final de Ajustes, botón con borde rojo, y confirmación que se
  enciende solo al escribir el nombre exacto del negocio. Sin casilla de «acepto».
  Explica qué se borra: negocio, empleados, turnos (también históricos), claves, y la
  cuenta completa con sus sesiones. Aviso de descargar antes el registro de jornada.
- **Reautenticación a los 10 minutos**: si la sesión tiene más tiempo, `403 {reason:"reauth"}`
  y `signOut` a `/login?callbackUrl=/settings`. El nombre del negocio no es segundo factor
  si se pide con la misma sesión.
- **Orden de borrado**: claves de API y candados (son vía de acceso, no dato), turnos,
  empleados, negocio, cuentas y sesiones, segundo barrido de claves, y `users` **al final**.
- **Supresión diferida**: `users.deletionStartedAt` marca la cuenta antes de tocar nada y
  corta el acceso al instante (las comprobaciones de sesión y de clave de API la tratan como
  inexistente). Si algo falla a mitad, la marca sobrevive y `finishPendingDeletions()` la
  termina desde `/api/cron/retention`.
- **Cuentas antiguas sin `users.businessId`**: no se contesta 200 con ceros. Se responde
  `409 deletion-pending`, la cuenta queda cerrada y el aviso del login dice que la supresión
  queda pendiente de revisión, sin prometer plazos.
- **Pantalla de cuenta huérfana**: quien ya no tiene negocio ve armazón, cerrar sesión y un
  enlace al aviso de privacidad, y los conteos reales de lo que se va a borrar.

## Números

- `a869b89..c387ac8`, **40 commits** ya en `main` (un push a `main` despliega). 59 ficheros,
  +4945 / −134.
- **632 tests** en verde, **38 de integración** contra Mongo real, `tsc` 0, build 0.
- `npm run test:integration` es nuevo: antes los 26 tests que prueban el aislamiento entre
  negocios no los lanzaba nadie y se saltaban en silencio.

## Cómo se verificó

- Cadena completa en el repo y en clones limpios: `npx tsc --noEmit`, `npm test`,
  `npm run build`, `npm run test:integration` con `MONGODB_TEST_URI` apuntando al Mongo local.
- **Mutaciones**: calidad lanzó 21 y 16 cayeron en rojo. Las cinco que sobreviven son capas
  redundantes o huecos de test, y las comprobó atacando el código, no el test.
- **Intercalación probada de verdad**: se inyectó una clave y un candado justo después del
  primer barrido; con el código real quedan 0 de los dos al final.
- **Producción**: despliegue `c387ac8` en estado `success`. `/login?deleted=pending` leído en
  navegador real: «…la supresión de tus datos queda pendiente de revisión…», y la cadena
  «se completará» ya no aparece.
- Manuel borró una cuenta de prueba creada hoy desde la app y terminó bien.

## Qué queda pendiente y de quién depende

1. **Relleno de `users.businessId` en producción** (de Manuel: falta la URI). La cuenta que
   existía antes de hoy no tiene el campo, así que si se borra cae en `409 deletion-pending`.
   `MONGODB_URI="…" node scripts/backfill-user-business-id.mjs` (ensayo) y luego `--apply`.
2. **Comprobar en la base** que tras el borrado de la cuenta de prueba no queda ninguna fila
   de empleado, turno, clave ni usuario. Solo se puede con la URI de producción.
3. **Deudas aceptadas por el gate de calidad**, ninguna bloqueante: `/login` no tiene test de
   cableado del `callbackUrl`, `%252F%252F` no está en la suite (solo lo vigila una sonda),
   el hueco de la intercalación no tiene test, el aviso de la huérfana parpadea mientras carga
   (y si el `GET` falla se queda), y `/..//evil.example` se acepta aunque resuelve interno.
4. **Renombrado a `shift-app-pro`**, que ya venía de antes.

## Trampas encontradas

- **Un test nuestro defendía una promesa falsa.** `deleted-notice.test.ts` exigía el texto
  «se completará», y el código no garantiza que se complete para las cuentas sin negocio.
  Al corregir el texto, tres tests se pusieron rojos: no por la corrección, sino porque
  fijaban la mentira. Lo detectó el CISO enfrentando texto y código, no un gate automático.
- **Se borraba la identidad antes de terminar la limpieza.** Con `users` fuera, quien se
  quedaba con datos a medias no podía reintentar: 401 para siempre. Por eso la marca primero
  y la fila al final.
- **La limpieza podía tocar un negocio ajeno.** Usaba `users.businessId` sin comprobar de
  quién era; la guarda de dueño del documento `Business` no protege a sus hijos. Ahora
  `businessClaim()` decide entre `owned`, `missing` y `foreign`, y con `foreign` no se toca
  ni una fila.
- **Un commit de los 40 iba firmado con el Gmail en un repo público.** Se reescribió solo ese
  rango con `git filter-branch … origin/main..HEAD` (no `filter-repo`, que habría tocado lo ya
  publicado) antes de empujar. Los 40 salieron con `manuelt15` noreply.
- **`tsc` antes del build falla** en un clon limpio por `PageProps`/`RouteContext`: son
  globales de Next 16 y los genera el build. No es un fallo del diff.
