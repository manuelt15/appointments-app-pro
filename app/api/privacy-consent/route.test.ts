import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PRIVACY_CONSENT_COOKIE, PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from '@/lib/legal/privacy'
import { PRIVACY_NOTICE_TICKET_COOKIE } from '@/lib/legal/privacy-consent'
import { GET, POST } from './route'

const signIn = vi.hoisted(() => vi.fn())
vi.mock('@/auth', () => ({ signIn }))

beforeEach(() => {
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
    const opened = GET()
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
    const { ticket } = await GET().json()
    expect((await POST(acceptance({ ticket }, 'other-browser'))).status).toBe(400)
    expect((await POST(acceptance({ ticket, version: '2026-11-25' }, ticket))).status).toBe(400)
    expect(signIn).not.toHaveBeenCalled()
  })
})
