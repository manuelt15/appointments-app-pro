import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PRIVACY_CONSENT_COOKIE, PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from '@/lib/legal/privacy'
import { PRIVACY_NOTICE_TICKET_COOKIE } from '@/lib/legal/privacy-consent'
import { AUTH_LIMIT, AUTH_WINDOW_MS, consume, resetRateLimits } from '@/lib/security/rate-limit'
import { GET as getTicket, POST } from './route'

// El GET no lee la peticion (no hay limite). Los tests se la pasan igualmente,
// con IP, para que un limitador futuro por IP se vea en rojo.
const GET = getTicket as unknown as (request: NextRequest) => ReturnType<typeof getTicket>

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
  it('el GET nunca se limita: 100 seguidos de la misma IP dan 200 y con ticket', () => {
    for (let i = 0; i < 100; i++) {
      const response = GET(opening('7.7.7.7'))
      expect(response.status).toBe(200)
      expect(response.cookies.get(PRIVACY_NOTICE_TICKET_COOKIE)?.value).toBeTruthy()
    }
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

  it('una peticion invalida no gasta cupo: 100 POST invalidos de la misma IP no impiden el valido', async () => {
    const { ticket } = await GET(opening()).json()
    const post = (over: { origin?: string; contentType?: string; body?: string; cookie?: string } = {}) =>
      new NextRequest('https://example.test/api/privacy-consent', {
        method: 'POST',
        headers: {
          origin: over.origin ?? 'https://example.test',
          'content-type': over.contentType ?? 'application/json',
          'x-real-ip': '7.7.7.7',
          cookie: `${PRIVACY_NOTICE_TICKET_COOKIE}=${over.cookie ?? ticket}`,
        },
        body: over.body ?? JSON.stringify({ accepted: true, provider: 'google', version: PRIVACY_NOTICE_VERSION, ticket }),
      })
    const invalid = [
      () => post({ origin: 'https://evil.test' }),
      () => post({ contentType: 'text/plain' }),
      () => post({ body: 'no es json' }),
      () => post({ body: JSON.stringify({ accepted: false, provider: 'google', version: PRIVACY_NOTICE_VERSION, ticket }) }),
      () => post({ cookie: 'otro-navegador' }),
    ]
    for (let i = 0; i < 100; i++) {
      const status = (await POST(invalid[i % invalid.length]())).status
      expect(status).not.toBe(429)
      expect(status).toBeGreaterThanOrEqual(400)
    }
    expect(signIn).not.toHaveBeenCalled()
    expect((await POST(post())).status).toBe(200)
    expect(signIn).toHaveBeenCalledTimes(1)
  })

  it('sin IP fiable no hay tope: nadie recibe 429 por un cubo compartido', () => {
    for (let i = 0; i < AUTH_LIMIT + 5; i++) expect(GET(opening()).status).toBe(200)
  })

  it('el GET sigue entregando ticket aunque el POST de esa IP este agotado', async () => {
    const { ticket } = await GET(opening()).json()
    const accept = () => new NextRequest('https://example.test/api/privacy-consent', {
      method: 'POST',
      headers: {
        origin: 'https://example.test',
        'content-type': 'application/json',
        'x-real-ip': '7.7.7.7',
        cookie: `${PRIVACY_NOTICE_TICKET_COOKIE}=${ticket}`,
      },
      body: JSON.stringify({ accepted: true, provider: 'google', version: PRIVACY_NOTICE_VERSION, ticket }),
    })
    for (let i = 0; i < AUTH_LIMIT; i++) await POST(accept())
    expect((await POST(accept())).status).toBe(429)
    expect(GET(opening('7.7.7.7')).status).toBe(200)
  })

  it('el cubo del POST de consentimiento es propio: agotar el de signin y el del GET no bloquea el POST', async () => {
    const { ticket } = await GET(opening()).json()
    for (let i = 0; i < AUTH_LIMIT; i++) {
      consume('auth-signin:7.7.7.7', AUTH_LIMIT, AUTH_WINDOW_MS)
      consume('consent-get:7.7.7.7', AUTH_LIMIT, AUTH_WINDOW_MS)
    }
    const response = await POST(new NextRequest('https://example.test/api/privacy-consent', {
      method: 'POST',
      headers: {
        origin: 'https://example.test',
        'content-type': 'application/json',
        'x-real-ip': '7.7.7.7',
        cookie: `${PRIVACY_NOTICE_TICKET_COOKIE}=${ticket}`,
      },
      body: JSON.stringify({ accepted: true, provider: 'google', version: PRIVACY_NOTICE_VERSION, ticket }),
    }))

    expect(response.status).toBe(200)
  })
})
