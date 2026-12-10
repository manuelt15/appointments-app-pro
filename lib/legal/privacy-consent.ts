import { createHmac, timingSafeEqual } from 'node:crypto'
import { cookies } from 'next/headers'
import { PRIVACY_CONSENT_COOKIE, PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from './privacy'

function sign(issuedAt: number, secret: string): Buffer {
  return createHmac('sha256', secret).update(`privacy-consent:${PRIVACY_NOTICE_VERSION}:${issuedAt}`).digest()
}

export function issuePrivacyConsent(now = Date.now()): string | null {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  if (!secret) return null
  return `${now}.${sign(now, secret).toString('hex')}`
}

export async function readPrivacyConsentCookie(): Promise<boolean> {
  const store = await cookies()
  const value = store.get(PRIVACY_CONSENT_COOKIE)?.value
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  const match = /^(\d{1,15})\.([a-f0-9]{64})$/.exec(value ?? '')
  if (!secret || !match) return false
  const issuedAt = Number(match[1])
  const age = Date.now() - issuedAt
  return age >= 0 && age < PRIVACY_CONSENT_MAX_AGE * 1000 &&
    timingSafeEqual(sign(issuedAt, secret), Buffer.from(match[2], 'hex'))
}

export async function clearPrivacyConsentCookie(): Promise<void> {
  const store = await cookies()
  store.delete(PRIVACY_CONSENT_COOKIE)
}
