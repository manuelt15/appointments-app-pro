import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ auth: vi.fn() }))

vi.mock('@/auth', () => ({ auth: mocks.auth }))

import { GET } from './route'

function request(cookie?: string) {
  return new NextRequest('http://localhost/api/session/expired', {
    headers: cookie ? { cookie } : {},
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('GET /api/session/expired', () => {
  it('con sesión viva manda a /home y no toca ninguna cookie', async () => {
    mocks.auth.mockResolvedValue({ user: { id: 'u1' } })

    const response = await GET(request('authjs.session-token=token-vivo'))

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('http://localhost/home')
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('sin sesión borra la cookie de sesión muerta y aterriza en /login', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(request('authjs.session-token=token-borrado'))

    expect(response.headers.get('location')).toBe('http://localhost/login')
    const cookies = response.headers.getSetCookie()
    expect(cookies).toHaveLength(1)
    expect(cookies[0]).toMatch(/^authjs\.session-token=;/)
    expect(cookies[0]).toMatch(/Expires=Thu, 01 Jan 1970/)
  })

  it('borra también los trozos y la variante __Secure- de producción', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(
      request(
        '__Secure-authjs.session-token.0=a; __Secure-authjs.session-token.1=b; authjs.callback-url=/home',
      ),
    )

    const cleared = response.headers.getSetCookie()
    expect(cleared.map((value) => value.split('=')[0]).sort()).toEqual([
      '__Secure-authjs.session-token.0',
      '__Secure-authjs.session-token.1',
    ])
  })

  it('sin cookies solo redirige, sin inventar Set-Cookie', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(request())

    expect(response.headers.get('location')).toBe('http://localhost/login')
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('la eliminación de las cookies __Secure- lleva Secure y Path=/ (si no, el navegador la rechaza)', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(
      request('__Secure-authjs.session-token.0=a; __Secure-authjs.session-token.1=b; __Secure-authjs.session-token=c'),
    )

    const cleared = response.headers.getSetCookie()
    expect(cleared).toHaveLength(3)
    for (const header of cleared) {
      expect(header).toMatch(/;\s*Secure/i)
      expect(header).toMatch(/;\s*Path=\//i)
      expect(header).toMatch(/Expires=Thu, 01 Jan 1970/)
    }
  })

  it('las cookies __Host- también se borran, con Secure y Path=/ y sin Domain', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(request('__Host-authjs.session-token=a; __Host-authjs.session-token.0=b'))

    const cleared = response.headers.getSetCookie()
    expect(cleared.map((value) => value.split('=')[0]).sort()).toEqual([
      '__Host-authjs.session-token',
      '__Host-authjs.session-token.0',
    ])
    for (const header of cleared) {
      expect(header).toMatch(/;\s*Secure/i)
      expect(header).toMatch(/;\s*Path=\//i)
      expect(header).not.toMatch(/Domain=/i)
    }
  })

  it('la cookie sin prefijo (http local) no se marca Secure', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(request('authjs.session-token=a'))

    expect(response.headers.getSetCookie()[0]).not.toMatch(/;\s*Secure/i)
  })

  it('borra también los nombres que Auth.js lee por prefijo (sufijo raro, fragmento no numérico)', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET(request('__Secure-authjs.session-tokenX=a; authjs.session-token.abc=b; otra=c'))

    const cleared = response.headers.getSetCookie()
    expect(cleared.map((v) => v.split('=')[0]).sort()).toEqual(['__Secure-authjs.session-tokenX', 'authjs.session-token.abc'])
    expect(cleared.find((v) => v.startsWith('__Secure-'))).toMatch(/;\s*Secure/i)
  })
})
