import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PRIVACY_CONSENT_COOKIE, PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from '@/lib/legal/privacy'
import { PRIVACY_NOTICE_TICKET_COOKIE } from '@/lib/legal/privacy-consent'
import { AUTH_LIMIT, resetRateLimits } from '@/lib/security/rate-limit'
import { GET, POST } from './route'

const signIn = vi.hoisted(() => vi.fn())
vi.mock('@/auth', () => ({ signIn }))

function opening(ip?: string) {
  return new NextRequest('https://example.test/api/privacy-consent', { headers: ip ? { 'x-real-ip': ip } : {} })
}

beforeEach(() => {
  resetRateLimits()
  vi.stubEnv('AUTH_SECRET', 'fixture-secret')
  signIn.mockReset().mockResolvedValue('https://provider.test/login?state=oauth-state')
})
afterEach(() => vi.unstubAllEnvs())

function acceptance(body: object, cookie?: string) {
  return new NextRequest('https://example.test/api/privacy-consent', {
    method: 'POST',
    headers: {
      origin: 'https://example.test',
      'content-type': 'application/json',
      ...(cookie ? { cookie: `${PRIVACY_NOTICE_TICKET_COOKIE}=${cookie}` } : {}),
    },
    body: JSON.stringify({ accepted: true, provider: 'google', version: PRIVACY_NOTICE_VERSION, ...body }),
  })
}

describe('/api/privacy-consent', () => {
  it('no acepta un POST sin haber abierto el aviso en ese navegador', async () => {
    expect((await POST(acceptance({}))).status).toBe(400)
    expect(signIn).not.toHaveBeenCalled()
  })

  it('emite el ticket al abrir el aviso y vincula la aceptación al inicio OAuth', async () => {
    const opened = GET(opening())
    const { ticket, version } = await opened.json()
    expect(version).toBe('2026-12-10')
    expect(opened.headers.get('cache-control')).toBe('no-store')
    expect(opened.cookies.get(PRIVACY_NOTICE_TICKET_COOKIE)?.value).toBe(ticket)

    const response = await POST(acceptance({ ticket, callbackUrl: '/business/new' }, ticket))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://provider.test/login?state=oauth-state' })
    expect(signIn).toHaveBeenCalledWith('google', { redirect: false, redirectTo: '/business/new' })
    expect(response.cookies.get(PRIVACY_CONSENT_COOKIE)).toMatchObject({
      path: '/api/auth/callback', httpOnly: true, sameSite: 'lax', maxAge: PRIVACY_CONSENT_MAX_AGE,
    })
    expect(response.cookies.get(PRIVACY_NOTICE_TICKET_COOKIE)?.maxAge).toBe(0)
  })

  it('no admite otro navegador ni un aviso de versión anterior', async () => {
    const { ticket } = await GET(opening()).json()
    expect((await POST(acceptance({ ticket }, 'other-browser'))).status).toBe(400)
    expect((await POST(acceptance({ ticket, version: '2026-11-25' }, ticket))).status).toBe(400)
    expect(signIn).not.toHaveBeenCalled()
  })
})

describe('/api/privacy-consent: limite por IP', () => {
  it('el GET corta con 429 y Retry-After al pasar el limite, y otra IP sigue pasando', () => {
    for (let i = 0; i < AUTH_LIMIT; i++) expect(GET(opening('7.7.7.7')).status).toBe(200)
    const blocked = GET(opening('7.7.7.7'))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('cache-control')).toBe('no-store')
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(blocked.cookies.get(PRIVACY_NOTICE_TICKET_COOKIE)).toBeUndefined()
    expect(GET(opening('8.8.8.8')).status).toBe(200)
  })

  it('el POST corta con 429 antes de iniciar OAuth', async () => {
    const { ticket } = await GET(opening()).json()
    const withIp = () => new NextRequest('https://example.test/api/privacy-consent', {
      method: 'POST',
      headers: {
        origin: 'https://example.test',
        'content-type': 'application/json',
        'x-real-ip': '7.7.7.7',
        cookie: `${PRIVACY_NOTICE_TICKET_COOKIE}=${ticket}`,
      },
      body: JSON.stringify({ accepted: true, provider: 'google', version: PRIVACY_NOTICE_VERSION, ticket }),
    })
    for (let i = 0; i < AUTH_LIMIT; i++) expect((await POST(withIp())).status).toBe(200)
    signIn.mockClear()
    const blocked = await POST(withIp())
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).not.toBeNull()
    expect(signIn).not.toHaveBeenCalled()
  })

  it('sin IP fiable no hay tope: nadie recibe 429 por un cubo compartido', () => {
    for (let i = 0; i < AUTH_LIMIT + 5; i++) expect(GET(opening()).status).toBe(200)
  })

  it('agotar el GET de una IP no bloquea el POST de esa misma IP', async () => {
    const { ticket } = await GET(opening()).json()
    for (let i = 0; i < AUTH_LIMIT; i++) expect(GET(opening('7.7.7.7')).status).toBe(200)
    expect(GET(opening('7.7.7.7')).status).toBe(429)
    const accepted = await POST(new NextRequest('https://example.test/api/privacy-consent', {
      method: 'POST',
      headers: {
        origin: 'https://example.test',
        'content-type': 'application/json',
        'x-real-ip': '7.7.7.7',
        cookie: `${PRIVACY_NOTICE_TICKET_COOKIE}=${ticket}`,
      },
      body: JSON.stringify({ accepted: true, provider: 'google', version: PRIVACY_NOTICE_VERSION, ticket }),
    }))
    expect(accepted.status).toBe(200)
  })
})
