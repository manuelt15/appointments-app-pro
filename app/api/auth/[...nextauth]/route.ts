import type { NextRequest } from 'next/server'
import { handlers } from '@/auth'
import { PRIVACY_CONSENT_COOKIE } from '@/lib/legal/privacy'
import { privacyOAuthAttempt } from '@/lib/legal/privacy-consent'
import { withExpiredSessionCookies } from '@/lib/auth/session-cookie'

export const { POST } = handlers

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
