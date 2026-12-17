import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ getToken: vi.fn(), revokeSession: vi.fn() }))

vi.mock('next-auth/jwt', () => ({ getToken: mocks.getToken }))
vi.mock('@/lib/auth/revoked-sessions', () => ({ revokeSession: mocks.revokeSession }))

import { POST } from './route'

function request(
  origin: string | null = 'http://localhost',
  cookie = 'authjs.session-token=t',
  extra: Record<string, string> = {},
) {
  const headers: Record<string, string> = { cookie, ...extra }
  if (origin) headers.origin = origin
  return new NextRequest('http://localhost/api/session/logout', { method: 'POST', headers })
}

const token = { id: 'u1', sid: 'sid-1', authAt: Date.now() }

beforeEach(() => {
  vi.clearAllMocks()
  process.env.AUTH_SECRET = 'secreto-de-prueba'
  mocks.getToken.mockResolvedValue(token)
  mocks.revokeSession.mockResolvedValue(undefined)
})

describe('POST /api/session/logout', () => {
  it('revoca la sesión de la cookie y responde 200', async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.revokeSession).toHaveBeenCalledWith(token)
  })

  it('si no puede escribir la revocación responde error y no dice que cerró', async () => {
    mocks.revokeSession.mockRejectedValue(new Error('mongo caído'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const response = await POST(request())

    expect(response.status).toBe(500)
    expect((await response.json()).success).toBe(false)
    spy.mockRestore()
  })

  it('rechaza un origen ajeno o ausente sin tocar nada', async () => {
    expect((await POST(request('https://evil.example'))).status).toBe(403)
    expect((await POST(request(null))).status).toBe(403)
    expect(mocks.revokeSession).not.toHaveBeenCalled()
    expect(mocks.getToken).not.toHaveBeenCalled()
  })

  it('sin cookie de sesión no hay nada que revocar y responde 200', async () => {
    mocks.getToken.mockResolvedValue(null)

    const response = await POST(request('http://localhost', ''))

    expect(response.status).toBe(200)
    expect(mocks.revokeSession).not.toHaveBeenCalled()
  })

  it('lee la cookie con el secreto del servidor y no acepta el encabezado Authorization', async () => {
    await POST(request('http://localhost', 'authjs.session-token=t', { authorization: 'Bearer token-colado' }))

    const args = mocks.getToken.mock.calls[0][0]
    expect(args.secret).toBe('secreto-de-prueba')
    expect(new Headers(args.req.headers).get('authorization')).toBeNull()
  })

  it('prueba el nombre de cookie seguro y el no seguro', async () => {
    mocks.getToken.mockResolvedValueOnce(null).mockResolvedValueOnce(token)

    await POST(request())

    expect(mocks.getToken.mock.calls.map(([a]) => a.secureCookie)).toEqual([true, false])
    expect(mocks.revokeSession).toHaveBeenCalledWith(token)
  })
})
