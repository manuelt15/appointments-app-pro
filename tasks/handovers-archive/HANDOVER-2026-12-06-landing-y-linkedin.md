# Handover 2026-12-06: landing pública y publicación en LinkedIn

## Qué se hizo

Shift App dejó de ser una app que solo se ve después de entrar. Ahora tiene landing pública en
la raíz y material de presentación para LinkedIn.

**Landing (`/`).** Con sesión sigue redirigiendo a `/home`; sin sesión renderiza
`components/landing/LandingPage.tsx`: titular, vídeo del recorrido dentro de una ventana macOS
dibujada en CSS, cuatro acciones reales y CTA a `/login` y `/register`. El middleware (`proxy.ts`)
deja `/` y `/shift-app/` fuera de la protección; el resto de la app sigue cerrada.

**Vídeo.** 14,5 s, 1280x800, 30 fps, 102.007 bytes, sin audio. Calendario, modal de nuevo turno,
selección de hora, creación, aviso "Turno creado" y el turno ya en la fila de Sara Molina.

**Sección de acciones.** Se descartaron las capturas de móvil y escritorio. En su lugar hay cuatro
acciones comprobables, cada una con la ruta donde se hace: descargar la semana en PDF, exportar el
historial de un mes, ver las horas por persona y crear o cambiar un turno desde la celda.

**No se anunció el envío por correo.** La UI existe y prepara los mensajes, pero
`lib/schedule/email.ts` lanza `EmailProviderNotConfigured` e `isEmailConfigured()` devuelve false.
Anunciarlo habría sido vender algo que no envía nada.

**Publicación.** Captura nueva con nombres reales (Lucía Fernández, Marcos Ruiz, Sara Molina,
Elena Vargas) en `docs/shift-app.png`, y `og:image` de 1200x630 en `public/shift-app/og.png`.
El README apunta a la landing, no al login.

## Commits

```
874642f  fix: nombre de la app y picker de horas en movil
436cbb1  feat(auth): deja el acceso solo con Google y GitHub
acdd5a7  feat(landing): muestra la landing publica en la raiz
0d02eca  feat(landing): el video acaba creando el turno y muestra el aviso
5670dfd  feat(landing): sustituye las capturas por una seccion de acciones reales
8836d2c  docs: captura en el README y video a 30 fps sin interpolacion
dfc5c86  feat(landing): imagen de previsualizacion y capturas con el equipo del ejemplo
```

Todos en `main`, desplegados en Vercel.

## Cómo se verificó

```
npm run lint     0 problemas
npm run build    compilado
npm test         669 pasan / 38 skipped (85 ficheros de 90)
```

En producción, no en local:

```
GET  /                                       200  (landing sin cookies)
GET  /  con sesión                           307 -> /home
GET  /dashboard /employees /history /settings 307 -> /login
GET  /api/employees /shifts /coverage /account /api-keys  401
GET  /shift-app/og.png                       200  78.871 bytes, 1200x630
GET  /shift-app/shift-app-cursor.mp4         200  102.007 bytes
<meta property="og:image" content="https://appointments-app-pro.vercel.app/shift-app/og.png"/>
<meta name="twitter:card" content="summary_large_image"/>
```

En móvil a 390 px: `scrollWidth` 390, sin desbordes.

## Trampas encontradas

- **`minterpolate` de ffmpeg emborrona capturas de pantalla.** Interpolar los 58 fotogramas a 30 fps
  mezclaba estados distintos y producía una animación pastosa, sobre todo al cerrarse el modal.
  La solución fue no tocar el fondo: duplicar los fotogramas (`fps=30`) y dibujar el cursor encima,
  que es lo único que necesita suavidad.
- **La `og:image` recortada se comía el aviso.** Recortar desde la captura dejaba fuera el toast,
  que vive en la franja superior. Se genera desde el fotograma del vídeo con
  `crop=1200:630:40:20`.
- **La base guarda UTC y la app pinta hora local.** Un turno creado a las 11:00 aparece como
  `10:00` en `mongosh`. No es un fallo: es la zona horaria del negocio.
- **El aviso de "Turno creado" ya existía** (`ShiftModal.tsx` + `<ThemedToaster />`). Un diagnóstico
  anterior lo dio por roto por medir con un viewport de 756x413 donde los clics caían fuera de pantalla.

## Pendiente

- **Envío por correo**, a la espera de Resend. Ver `pending.md`.
- **Emails en el historial de los repos públicos.** `appointments-app-pro` tiene 105 commits con
  el Gmail y 2 con `manuel@santayanahome.com`; `indice`, 44 con el Gmail. Manuel decidió el
  2026-12-06 dejarlo como está: no hay secretos, solo exposición del correo. No volver a proponerlo
  salvo que lo pida.
- **Caché de LinkedIn.** La tarjeta ya está desplegada; si sale vieja al pegar el enlace, se
  refresca con el Post Inspector.
