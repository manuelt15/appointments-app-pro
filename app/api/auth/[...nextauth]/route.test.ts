import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { AUTH_LIMIT, AUTH_WINDOW_MS, consume, resetRateLimits } from '@/lib/security/rate-limit'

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
})
