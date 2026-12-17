import type { NextRequest } from 'next/server'
import { handlers } from '@/auth'
import { PRIVACY_CONSENT_COOKIE } from '@/lib/legal/privacy'
import { privacyOAuthAttempt } from '@/lib/legal/privacy-consent'
import { limitByIp } from '@/lib/security/rate-limit'

// El POST (inicio de sesion, cierre de sesion) lleva limite por IP. El GET no:
// es el callback de OAuth y lo dispara el proveedor, cortarlo rompe el login.
export function POST(request: NextRequest) {
  return limitByIp(request, 'auth-post') ?? handlers.POST(request)
}

export function GET(request: NextRequest) {
  const provider = /\/callback\/(google|github)$/.exec(request.nextUrl.pathname)?.[1]
  const state = request.nextUrl.searchParams.get('state')
  const proof = request.cookies.get(PRIVACY_CONSENT_COOKIE)?.value
  if (!provider || !state || !proof) return handlers.GET(request)
  // El contexto solo llega al guard y al adaptador después de que Auth.js
  // haya validado el state y su cookie del navegador.
  return privacyOAuthAttempt.run({ provider, state, proof }, () => handlers.GET(request))
}
