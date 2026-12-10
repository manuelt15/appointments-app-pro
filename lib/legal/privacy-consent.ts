import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from './privacy'

export const PRIVACY_NOTICE_TICKET_COOKIE = 'privacy_notice_ticket'
export const privacyOAuthAttempt = new AsyncLocalStorage<{ provider: string; state: string; proof: string }>()

const MAX_AGE_MS = PRIVACY_CONSENT_MAX_AGE * 1000

function mac(purpose: string, value: string): Buffer | undefined {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  if (!secret) return
  return createHmac('sha256', secret).update(`${purpose}:${PRIVACY_NOTICE_VERSION}:${value}`).digest()
}

function matches(actual: string, expected: Buffer | undefined) {
  return !!expected && timingSafeEqual(expected, Buffer.from(actual, 'hex'))
}

function current(openedAt: number, now: number) {
  return openedAt <= now && now - openedAt < MAX_AGE_MS
}

export function issuePrivacyNoticeTicket(now = Date.now()) {
  const ticket = `${now}.${randomBytes(32).toString('hex')}`
  const signature = mac('privacy-notice', ticket)
  return signature ? `${ticket}.${signature.toString('hex')}` : null
}

export function readPrivacyNoticeTicket(ticket: string, now = Date.now()) {
  const match = /^(\d{1,15})\.([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(ticket)
  if (!match) return null
  const [, opened, nonce, signature] = match
  const openedAt = Number(opened)
  return current(openedAt, now) && matches(signature, mac('privacy-notice', `${opened}.${nonce}`))
    ? { openedAt, nonce }
    : null
}

export function issuePrivacyConsent(ticket: string, provider: string, state: string, now = Date.now()) {
  const notice = readPrivacyNoticeTicket(ticket, now)
  if (!notice || !state) return null
  const payload = `${notice.openedAt}.${notice.nonce}.${now}`
  const signature = mac('privacy-oauth', JSON.stringify([provider, state, payload]))
  return signature ? `${payload}.${signature.toString('hex')}` : null
}

export function readPrivacyConsent(provider?: string, now = Date.now()) {
  const attempt = privacyOAuthAttempt.getStore()
  if (!attempt || (provider !== undefined && provider !== attempt.provider)) return null
  const match = /^(\d{1,15}\.[a-f0-9]{64}\.\d{1,15})\.([a-f0-9]{64})$/.exec(attempt.proof)
  if (!match) return null
  const [, payload, signature] = match
  const [opened, nonce, accepted] = payload.split('.')
  const openedAt = Number(opened)
  const acceptedAt = Number(accepted)
  if (!current(openedAt, now) || acceptedAt < openedAt || acceptedAt > now) return null
  if (!matches(signature, mac('privacy-oauth', JSON.stringify([attempt.provider, attempt.state, payload])))) return null
  return { nonce, acceptedAt: new Date(acceptedAt), expiresAt: new Date(openedAt + MAX_AGE_MS + 60_000) }
}
