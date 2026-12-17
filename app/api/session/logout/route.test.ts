import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { encode } from 'next-auth/jwt'

// Cookies de sesión reales: el logout elige y valida la cookie con la MISMA
// función que el vínculo (lib/auth/session-cookie.ts). Solo la base es un doble.
const mocks = vi.hoisted(() => ({ usersFindOne: vi.fn(), revokedFindOne: vi.fn(), revokeSession: vi.fn() }))

vi.mock('@/lib/mongodb/client', () => ({
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) =>
        name === 'revokedsessions'
          ? { findOne: mocks.revokedFindOne, createIndex: vi.fn(), updateOne: vi.fn() }
          : { findOne: mocks.usersFindOne },
    }),
  }),
}))
// `isSessionRevoked` real (lo usa la validación); solo se sustituye la escritura.
vi.mock('@/lib/auth/revoked-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/revoked-sessions')>()),
  revokeSession: mocks.revokeSession,
}))

import { POST } from './route'

const SECRET = 'secreto-de-prueba'
const SECURE_NAME = '__Secure-authjs.session-token'
const PLAIN_NAME = 'authjs.session-token'
const USER = 'a1b2c3d4e5f6071829ab0101'

async function sealed(name: string, sid: string, extra: Record<string, unknown> = {}) {
  return encode({
    token: { sub: USER, id: USER, sid, authAt: Date.now() - 60_000, ...extra },
    secret: SECRET,
    salt: name,
  })
}

function request({
  origin = 'https://app.example',
  cookie = '',
  url = 'https://app.example/api/session/logout',
  forwardedProto,
}: { origin?: string | null; cookie?: string; url?: string; forwardedProto?: string } = {}) {
  const headers: Record<string, string> = { cookie }
  if (origin) headers.origin = origin
  if (forwardedProto) headers['x-forwarded-proto'] = forwardedProto
  return new NextRequest(url, { method: 'POST', headers })
}

const HTTP = { origin: 'http://localhost:3000', url: 'http://localhost:3000/api/session/logout' }

beforeEach(() => {
  vi.clearAllMocks()
  process.env.AUTH_SECRET = SECRET
  delete process.env.AUTH_URL
  delete process.env.NEXTAUTH_URL
  mocks.usersFindOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedFindOne.mockResolvedValue(null)
  mocks.revokeSession.mockResolvedValue(undefined)
})

const revokedSids = () => mocks.revokeSession.mock.calls.map(([s]) => s.sid)

describe('POST /api/session/logout', () => {
  it('revoca la sesión de la cookie y responde 200', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-1')}`

    const response = await POST(request({ cookie }))

    expect(response.status).toBe(200)
    expect(mocks.revokeSession).toHaveBeenCalledWith(expect.objectContaining({ sid: 'sid-1', userId: USER }))
  })

  it('con las dos cookies, en https revoca el sid de la segura; en http, el de la normal', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-segura')}; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-normal')}`

    await POST(request({ cookie }))
    await POST(request({ cookie, ...HTTP }))

    expect(revokedSids()).toEqual(['sid-segura', 'sid-normal'])
  })

  it('X-Forwarded-Proto manda sobre el protocolo de la URL, como en Auth.js', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-segura')}; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-normal')}`

    await POST(request({ cookie, ...HTTP, forwardedProto: 'https' }))

    expect(revokedSids()).toEqual(['sid-segura'])
  })

  it('dos sesiones independientes del mismo usuario: el logout de una revoca solo la suya', async () => {
    const a = `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-A')}`
    const b = `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-B')}`

    await POST(request({ cookie: a, ...HTTP }))
    expect(revokedSids()).toEqual(['sid-A'])

    await POST(request({ cookie: b, ...HTTP }))
    expect(revokedSids()).toEqual(['sid-A', 'sid-B'])
  })

  it('si no puede escribir la revocación responde error y no dice que cerró', async () => {
    mocks.revokeSession.mockRejectedValue(new Error('mongo caído'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-1')}`

    const response = await POST(request({ cookie }))

    expect(response.status).toBe(500)
    expect((await response.json()).success).toBe(false)
    spy.mockRestore()
  })

  it('rechaza un origen ajeno o ausente sin tocar nada', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-1')}`

    expect((await POST(request({ origin: 'https://evil.example', cookie }))).status).toBe(403)
    expect((await POST(request({ origin: null, cookie }))).status).toBe(403)
    expect(mocks.revokeSession).not.toHaveBeenCalled()
  })

  it('sin cookie válida (ausente, solo la del otro esquema, revocada o caducada) responde 200 sin escribir', async () => {
    expect((await POST(request())).status).toBe(200)
    // https y solo existe la cookie normal: no se prueba «la otra».
    expect((await POST(request({ cookie: `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-n')}` }))).status).toBe(200)
    mocks.revokedFindOne.mockResolvedValue({ _id: 'sid-r' })
    expect((await POST(request({ cookie: `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-r')}` }))).status).toBe(200)
    mocks.revokedFindOne.mockResolvedValue(null)
    const vieja = await sealed(SECURE_NAME, 'sid-v', { authAt: Date.now() - 31 * 24 * 60 * 60 * 1000 })
    expect((await POST(request({ cookie: `${SECURE_NAME}=${vieja}` }))).status).toBe(200)

    expect(mocks.revokeSession).not.toHaveBeenCalled()
  })

  it('no acepta el encabezado Authorization como sesión', async () => {
    const token = await sealed(SECURE_NAME, 'sid-bearer')
    const req = new NextRequest('https://app.example/api/session/logout', {
      method: 'POST',
      headers: { origin: 'https://app.example', authorization: `Bearer ${token}` },
    })

    expect((await POST(req)).status).toBe(200)
    expect(mocks.revokeSession).not.toHaveBeenCalled()
  })
})
