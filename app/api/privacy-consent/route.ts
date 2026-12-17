import { NextResponse, type NextRequest } from 'next/server'
import { signIn } from '@/auth'
import { apiError } from '@/lib/api/response'
import { safeReturnPath } from '@/lib/auth/return-path'
import { issuePrivacyConsent, issuePrivacyNoticeTicket, PRIVACY_NOTICE_TICKET_COOKIE, readPrivacyNoticeTicket } from '@/lib/legal/privacy-consent'
import { PRIVACY_CONSENT_COOKIE, PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from '@/lib/legal/privacy'
import { limitByIp } from '@/lib/security/rate-limit'

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  maxAge: PRIVACY_CONSENT_MAX_AGE,
}

// Sin limite por IP a proposito: si esta peticion devuelve 429, AuthCard memoriza
// el fallo y la pantalla de login se queda sin ticket hasta recargar, y una IP
// publica compartida dejaria a todos sin entrar. Se limita el POST, que es el
// que inicia OAuth.
export function GET() {
  const ticket = issuePrivacyNoticeTicket()
  if (!ticket) return apiError('Privacy acceptance unavailable', 503)
  const response = NextResponse.json({ ticket, version: PRIVACY_NOTICE_VERSION }, { headers: { 'Cache-Control': 'no-store' } })
  response.cookies.set(PRIVACY_NOTICE_TICKET_COOKIE, ticket, { ...cookieOptions, path: '/api/privacy-consent' })
  return response
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) return apiError('Invalid origin', 403)
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return apiError('Expected JSON', 415)
  }
  const body = await request.json().catch(() => null)
  const { provider, ticket } = body ?? {}
  if (body?.accepted !== true || (provider !== 'google' && provider !== 'github') ||
      body.version !== PRIVACY_NOTICE_VERSION || typeof ticket !== 'string' ||
      ticket !== request.cookies.get(PRIVACY_NOTICE_TICKET_COOKIE)?.value || !readPrivacyNoticeTicket(ticket)) {
    return apiError('Open the current privacy notice before accepting it', 400)
  }

  // El cupo solo cuenta peticiones validas (origen, formato, cuerpo y ticket ya
  // comprobados): las invalidas no gastan cupo, asi que una IP compartida no se
  // agota con basura. Va justo antes de signIn, que es el trabajo OAuth que se acota.
  const limited = limitByIp(request, 'consent-post')
  if (limited) return limited

  // Auth.js inicia el flujo y guarda su propia cookie de state. No se firma
  // un state elegido por el cliente: debe venir de este mismo inicio OAuth.
  const destination = new URL(await signIn(provider, {
    redirect: false,
    redirectTo: safeReturnPath(typeof body.callbackUrl === 'string' ? body.callbackUrl : null),
  }))
  const proof = issuePrivacyConsent(ticket, provider, destination.searchParams.get('state') ?? '')
  if (!proof) return apiError('Privacy acceptance unavailable', 503)

  const response = NextResponse.json({ url: destination.href })
  response.cookies.set(PRIVACY_CONSENT_COOKIE, proof, { ...cookieOptions, path: '/api/auth/callback' })
  response.cookies.set(PRIVACY_NOTICE_TICKET_COOKIE, '', { ...cookieOptions, path: '/api/privacy-consent', maxAge: 0 })
  return response
}
