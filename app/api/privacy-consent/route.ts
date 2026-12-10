import { NextResponse, type NextRequest } from 'next/server'
import { apiError } from '@/lib/api/response'
import { issuePrivacyConsent } from '@/lib/legal/privacy-consent'
import { PRIVACY_CONSENT_COOKIE, PRIVACY_CONSENT_MAX_AGE } from '@/lib/legal/privacy'

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) return apiError('Invalid origin', 403)
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return apiError('Expected JSON', 415)
  }
  const body = await request.json().catch(() => null)
  if (body?.accepted !== true) return apiError('Privacy acceptance is required', 400)
  const proof = issuePrivacyConsent()
  if (!proof) return apiError('Privacy acceptance unavailable', 503)

  const response = NextResponse.json({ success: true, data: { ok: true } })
  response.cookies.set({
    name: PRIVACY_CONSENT_COOKIE,
    value: proof,
    maxAge: PRIVACY_CONSENT_MAX_AGE,
    ...cookieOptions,
  })
  return response
}

export async function DELETE() {
  const response = NextResponse.json({ success: true, data: { ok: true } })
  response.cookies.set({
    name: PRIVACY_CONSENT_COOKIE,
    value: '',
    maxAge: 0,
    ...cookieOptions,
  })
  return response
}
