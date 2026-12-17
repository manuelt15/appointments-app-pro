import { NextResponse, type NextRequest } from 'next/server'
import { apiError } from '@/lib/api/response'
import { readSessionToken } from '@/lib/auth/session-cookie'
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

  const token = await readSessionToken(request.headers.get('cookie') ?? '')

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
