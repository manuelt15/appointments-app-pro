import { NextResponse, type NextRequest } from 'next/server'
import { apiError } from '@/lib/api/response'
import { resolveSessionCookie, sessionCookieIsSecure } from '@/lib/auth/session-cookie'
import { revokeSession } from '@/lib/auth/revoked-sessions'

/**
 * Cierre de sesión con resultado: apunta SOLO la sesión de esta cookie como
 * revocada (ver lib/auth/revoked-sessions.ts) y responde error si no puede
 * escribirlo, para que la interfaz no diga que ha cerrado cuando una copia del
 * token seguiría valiendo. Lo llama `Sidebar` antes de `signOut()`.
 *
 * La cookie se elige y se valida con la MISMA función que el vínculo OAuth
 * (lib/auth/session-cookie.ts): el nombre sale de la regla de Auth.js (https →
 * `__Secure-`) y se revoca el `sid` de ese token, no el de otra lectura.
 *
 * Solo POST y con comprobación de origen, como las demás rutas de sesión: un
 * GET o un POST de otro sitio no puede cerrar la sesión de nadie.
 */
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) return apiError('Invalid origin', 403)

  const secure = sessionCookieIsSecure({
    envUrl: process.env.AUTH_URL ?? process.env.NEXTAUTH_URL,
    forwardedProto: request.headers.get('x-forwarded-proto'),
    fallbackProtocol: request.nextUrl.protocol,
  })
  const session = (await resolveSessionCookie(request.headers.get('cookie') ?? '', secure))?.valid

  // Sin cookie válida no hay sesión que revocar (el cierre es idempotente).
  if (session) {
    try {
      await revokeSession(session)
    } catch (error) {
      console.error('No se pudo revocar la sesión al cerrar', error)
      return apiError('Could not revoke the session', 500)
    }
  }
  return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
}
