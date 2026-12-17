import { NextResponse, type NextRequest } from 'next/server'
import { decode } from 'next-auth/jwt'
import { apiError } from '@/lib/api/response'
import { listSessionCookies, sessionStoreValues } from '@/lib/auth/session-cookie'
import { revokeSession } from '@/lib/auth/revoked-sessions'

/**
 * Cierre de sesión con resultado: apunta como revocadas TODAS las sesiones que
 * trae la petición (ver lib/auth/revoked-sessions.ts) y responde error si no
 * puede escribir alguna, para que la interfaz no diga que ha cerrado cuando una
 * copia del token seguiría valiendo. Lo llama `Sidebar` antes de `signOut()`.
 *
 * No elige una cookie: lee la cabecera `Cookie` cruda, lista cada cookie de
 * sesión (ambos prefijos, fragmentos reensamblados, cada aparición de un nombre
 * repetido; lib/auth/session-cookie.ts), decodifica cada una con el secreto del
 * servidor y revoca el `sid` de cada token que descifre y lo traiga. Las
 * sesiones de otros navegadores del mismo usuario no viajan en esta petición y
 * no se tocan. Nunca se acepta `Authorization: Bearer`.
 *
 * Solo POST y con comprobación de origen, como las demás rutas de sesión: un
 * GET o un POST de otro sitio no puede cerrar la sesión de nadie.
 */
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) return apiError('Invalid origin', 403)

  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  const tokens = new Map<string, Record<string, unknown>>()
  const header = request.headers.get('cookie') ?? ''
  // Cada cookie por separado Y la reconstrucción exacta de `SessionStore` por
  // prefijo (la que Auth.js entrega a `decode`; ver `sessionStoreValues`): si
  // alguna descifra a un token con `sid`, se revoca también.
  for (const { name, value } of [...listSessionCookies(header), ...sessionStoreValues(header)]) {
    try {
      const token = await decode({ token: value, secret: secret as string, salt: name })
      if (token && typeof token.sid === 'string' && token.sid.length > 0) tokens.set(token.sid, token)
    } catch {
      // Ilegible, de otra firma o caducada: no hay nada que revocar.
    }
  }

  // Se intentan todas aunque una falle; basta una que falle para no dar el cierre por hecho.
  const results = await Promise.allSettled([...tokens.values()].map((token) => revokeSession(token)))
  const failed = results.filter((r) => r.status === 'rejected')
  if (failed.length > 0) {
    console.error('No se pudo revocar la sesión al cerrar', (failed[0] as PromiseRejectedResult).reason)
    return apiError('Could not revoke the session', 500)
  }
  return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
}
