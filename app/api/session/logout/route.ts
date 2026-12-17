import { NextResponse, type NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { apiError } from '@/lib/api/response'
import { revokeSession } from '@/lib/auth/revoked-sessions'

/**
 * Cierre de sesión con resultado: apunta SOLO la sesión de esta cookie como
 * revocada (ver lib/auth/revoked-sessions.ts) y responde error si no puede
 * escribirlo, para que la interfaz no diga que ha cerrado cuando una copia del
 * token seguiría valiendo. Lo llama `Sidebar` antes de `signOut()`.
 *
 * Solo POST y con comprobación de origen, como las demás rutas de sesión: un
 * GET o un POST de otro sitio no puede cerrar la sesión de nadie.
 */
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) return apiError('Invalid origin', 403)

  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  // Solo la cookie: nunca un `Authorization: Bearer` que la librería también
  // aceptaría. Se prueba el nombre seguro (`__Secure-`, producción en https) y
  // el normal, sin adivinar el esquema detrás de un proxy.
  const req = { headers: new Headers({ cookie: request.headers.get('cookie') ?? '' }) }
  let token = null
  for (const secureCookie of [true, false]) {
    token = await getToken({ req, secret, secureCookie })
    if (token) break
  }

  // Sin cookie legible no hay sesión que revocar (el cierre es idempotente).
  if (token) {
    try {
      await revokeSession(token)
    } catch (error) {
      console.error('No se pudo revocar la sesión al cerrar', error)
      return apiError('Could not revoke the session', 500)
    }
  }
  return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
}
