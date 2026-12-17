import { NextResponse, type NextRequest } from 'next/server'
import { auth } from '@/auth'
import { SESSION_COOKIE_PREFIXES } from '@/lib/auth/session-cookie'

/**
 * Puerta de salida de una sesión muerta.
 *
 * La estrategia de sesión es JWT (`auth.config.ts`), así que al borrar la cuenta
 * el token que el navegador ya tiene sigue firmado y sin caducar: `auth()` deja
 * de dar identidad porque lo comprueba contra la base de datos, pero el proxy de
 * edge —que no puede consultar nada— sigue viendo un token válido y devuelve
 * `/login` a `/home`, mientras el layout de `(main)` devuelve `/home` a `/login`:
 * un bucle de redirecciones.
 *
 * Un componente de servidor no puede borrar cookies, así que el layout manda
 * aquí cuando `auth()` no da identidad. Con sesión viva no se toca nada (`/home`
 * y adelante); sin sesión se borran las cookies de sesión que el navegador
 * arrastre y se aterriza en `/login`, ya sin bucle.
 */
export async function GET(request: NextRequest) {
  const session = await auth()
  if (session?.user?.id) return NextResponse.redirect(new URL('/home', request.url))

  const response = NextResponse.redirect(new URL('/login', request.url))
  // Nunca se borra una cookie de una sesión viva: con sesión, arriba ya se ha
  // salido. Aquí solo quedan las que no resuelven identidad.
  for (const { name } of request.cookies.getAll()) {
    if (!isSessionCookie(name)) continue
    // Un `Set-Cookie` que borra una cookie con prefijo `__Secure-` o `__Host-`
    // solo lo acepta el navegador si lleva `Secure` (y `__Host-` además exige
    // `Path=/` y no llevar `Domain`). Sin `Secure` la cookie no se borraba y el
    // proxy, que la sigue viendo viva, rebotaba /login a /home en bucle.
    response.cookies.set({
      name,
      value: '',
      path: '/',
      expires: new Date(0),
      maxAge: 0,
      httpOnly: true,
      sameSite: 'lax',
      secure: /^__(Secure|Host)-/.test(name),
    })
  }
  return response
}

/**
 * La cookie de sesión de Auth.js y sus trozos (una sesión larga se parte en
 * `authjs.session-token.0`, `.1`…). En producción el nombre lleva el prefijo
 * `__Secure-` porque el sitio va por https; `__Host-` se contempla por si se
 * configurase así.
 */
function isSessionCookie(name: string): boolean {
  // Misma regla que Auth.js (`SessionStore`): todo nombre que empiece por el prefijo.
  return SESSION_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix))
}
