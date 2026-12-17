import type { NextRequest } from 'next/server'
import { handlers } from '@/auth'
import { PRIVACY_CONSENT_COOKIE } from '@/lib/legal/privacy'
import { privacyOAuthAttempt } from '@/lib/legal/privacy-consent'
import { withExpiredSessionCookies } from '@/lib/auth/session-cookie'
import { limitByIp } from '@/lib/security/rate-limit'

// Solo el inicio de sesion (POST /api/auth/signin/...) lleva limite por IP. Fuera
// del cupo quedan el cierre de sesion, la sesion y el csrf: una IP publica
// compartida (oficina, red movil) no puede dejar al dueño sin salir de su cuenta.
// El GET tampoco: es el callback de OAuth y lo dispara el proveedor.
const SIGNIN_PATH = /^\/api\/auth\/signin(\/|$)/

export function POST(request: NextRequest) {
  const limited = SIGNIN_PATH.test(request.nextUrl.pathname) ? limitByIp(request, 'auth-signin') : null
  return limited ?? handlers.POST(request)
}

export async function GET(request: NextRequest) {
  const provider = /\/callback\/(google|github)$/.exec(request.nextUrl.pathname)?.[1]
  const state = request.nextUrl.searchParams.get('state')
  const proof = request.cookies.get(PRIVACY_CONSENT_COOKIE)?.value
  if (!provider || !state || !proof) return withExpiredSessionCookies(await handlers.GET(request))
  // El contexto solo llega al guard y al adaptador después de que Auth.js
  // haya validado el state y su cookie del navegador.
  return withExpiredSessionCookies(
    await privacyOAuthAttempt.run({ provider, state, proof }, () => handlers.GET(request)),
  )
}
