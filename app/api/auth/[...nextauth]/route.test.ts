import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { AUTH_LIMIT, AUTH_WINDOW_MS, consume, resetRateLimits } from '@/lib/security/rate-limit'
import { PRIVACY_CONSENT_COOKIE } from '@/lib/legal/privacy'

const handlers = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }))
vi.mock('@/auth', () => ({ handlers }))

import { GET, POST } from './route'

beforeEach(() => {
  resetRateLimits()
  handlers.GET.mockReset().mockResolvedValue(new Response('ok'))
  handlers.POST.mockReset().mockResolvedValue(new Response('ok'))
})

const req = (method: string, ip?: string, path = 'signin/google') =>
  new NextRequest(`https://example.test/api/auth/${path}`, { method, headers: ip ? { 'x-real-ip': ip } : {} })

const PLAIN = 'authjs.session-token'

// Lo que Auth.js devuelve en el callback cuando el `jwt` devuelve null: su
// borrado con Max-Age=0 se queda sin caducidad al fundirlo Next.
const emptySessionResponse = () => {
  const res = new Response(null, { status: 302, headers: { location: '/home' } })
  res.headers.append('set-cookie', `${PLAIN}=; Path=/; HttpOnly`)
  return res
}
const EXPIRED_PLAIN = `${PLAIN}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=lax`


describe('/api/auth/[...nextauth]', () => {
  it('el POST de signin corta con 429 y Retry-After al pasar el limite sin llegar a Auth.js', async () => {
    for (let i = 0; i < AUTH_LIMIT; i++) expect((await POST(req('POST', '7.7.7.7'))).status).toBe(200)
    handlers.POST.mockClear()
    const blocked = await POST(req('POST', '7.7.7.7'))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('cache-control')).toBe('no-store')
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(handlers.POST).not.toHaveBeenCalled()
    expect((await POST(req('POST', '8.8.8.8'))).status).toBe(200)
  })

  it('agotado el cupo de signin, signout, session y csrf de esa IP no dan 429', async () => {
    for (let i = 0; i <= AUTH_LIMIT; i++) await POST(req('POST', '7.7.7.7'))
    expect((await POST(req('POST', '7.7.7.7'))).status).toBe(429)
    for (const path of ['signout', 'session', 'csrf']) {
      handlers.POST.mockClear()
      expect((await POST(req('POST', '7.7.7.7', path))).status).toBe(200)
      expect(handlers.POST).toHaveBeenCalledTimes(1)
    }
  })

  it('hacer signout muchas veces no gasta el cupo de signin', async () => {
    for (let i = 0; i < AUTH_LIMIT + 10; i++) expect((await POST(req('POST', '7.7.7.7', 'signout'))).status).toBe(200)
    expect((await POST(req('POST', '7.7.7.7'))).status).toBe(200)
  })

  it('el GET (callback de OAuth) nunca se limita', async () => {
    for (let i = 0; i < AUTH_LIMIT + 10; i++) expect((await GET(req('GET', '7.7.7.7'))).status).toBe(200)
  })

  it('el cubo del POST de auth es propio y no se comparte con el aviso de privacidad', async () => {
    for (let i = 0; i < AUTH_LIMIT; i++) {
      consume('consent-get:7.7.7.7', AUTH_LIMIT, AUTH_WINDOW_MS)
      consume('consent-post:7.7.7.7', AUTH_LIMIT, AUTH_WINDOW_MS)
    }
    expect((await POST(req('POST', '7.7.7.7'))).status).toBe(200)
  })

  it('el GET caduca de verdad la cookie de sesión vacía que devuelve Auth.js', async () => {
    handlers.GET.mockResolvedValue(emptySessionResponse())

    const res = await GET(req('GET', '1.1.1.1', 'callback/github?state=s'))

    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/home')
    expect(res.headers.getSetCookie()).toEqual([EXPIRED_PLAIN])
  })

  it('el GET dentro del intento OAuth con prueba de privacidad también caduca la cookie vacía', async () => {
    handlers.GET.mockResolvedValue(emptySessionResponse())
    const request = new NextRequest('https://example.test/api/auth/callback/github?state=s', {
      method: 'GET',
      headers: { cookie: `${PRIVACY_CONSENT_COOKIE}=prueba` },
    })

    const res = await GET(request)

    expect(handlers.GET).toHaveBeenCalledTimes(1)
    expect(res.headers.getSetCookie()).toEqual([EXPIRED_PLAIN])
  })

  it('el GET sin cookies de sesión vacías devuelve la respuesta de Auth.js tal cual', async () => {
    const original = new Response('ok')
    handlers.GET.mockResolvedValue(original)

    expect(await GET(req('GET', '2.2.2.2'))).toBe(original)
  })

  it('el POST no pasa por el reescritor de cookies de sesión: su Set-Cookie sale intacto', async () => {
    const original = emptySessionResponse()
    handlers.POST.mockResolvedValue(original)

    const res = await POST(req('POST', '9.9.9.9', 'signout'))

    expect(res).toBe(original)
    expect(res.headers.getSetCookie()).toEqual([`${PLAIN}=; Path=/; HttpOnly`])
  })
})
