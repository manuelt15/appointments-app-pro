import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { encode } from 'next-auth/jwt'

// Cookies de sesión reales (JWE firmado): el logout decodifica CADA cookie de
// sesión de la cabecera cruda y revoca el `sid` de cada una. Solo se sustituye
// la escritura de la revocación.
const mocks = vi.hoisted(() => ({ revokeSession: vi.fn() }))

// `revoked-sessions` importa el cliente de Mongo; aquí no se usa la base.
vi.mock('@/lib/mongodb/client', () => ({ clientPromise: Promise.resolve({}) }))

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

function request({ origin = 'https://app.example', cookie = '' }: { origin?: string | null; cookie?: string } = {}) {
  const headers: Record<string, string> = { cookie }
  if (origin) headers.origin = origin
  return new NextRequest('https://app.example/api/session/logout', { method: 'POST', headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.AUTH_SECRET = SECRET
  mocks.revokeSession.mockResolvedValue(undefined)
})

const revokedSids = () => mocks.revokeSession.mock.calls.map(([s]) => s.sid).sort()

describe('POST /api/session/logout: revoca todas las cookies de sesión de la petición', () => {
  it('con una cookie revoca su sid y responde 200', async () => {
    const response = await POST(request({ cookie: `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-1')}` }))

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(revokedSids()).toEqual(['sid-1'])
  })

  it('sin AUTH_SECRET usa NEXTAUTH_SECRET para descifrar y revocar la cookie', async () => {
    delete process.env.AUTH_SECRET
    process.env.NEXTAUTH_SECRET = SECRET
    try {
      const response = await POST(request({ cookie: `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-legacy')}` }))

      expect(response.status).toBe(200)
      expect(revokedSids()).toEqual(['sid-legacy'])
    } finally {
      delete process.env.NEXTAUTH_SECRET
    }
  })

  it('con la cookie segura y la normal de sesiones distintas, revoca las dos', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-segura')}; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-normal')}`

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-normal', 'sid-segura'])
  })

  it('con un nombre repetido dos veces con tokens distintos, revoca los dos', async () => {
    const cookie = `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-primero')}; x=1; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-segundo')}`

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-primero', 'sid-segundo'])
  })

  it('con una cookie fragmentada revoca el sid del token reensamblado', async () => {
    const value = await sealed(SECURE_NAME, 'sid-fragmentada')
    const half = Math.floor(value.length / 2)
    const cookie = `${SECURE_NAME}.1=${value.slice(half)}; ${SECURE_NAME}.0=${value.slice(0, half)}`

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-fragmentada'])
  })

  it('una sesión de otro navegador del mismo usuario (sin cookie en esta petición) no se toca', async () => {
    const cookie = `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-este-navegador')}`
    await sealed(PLAIN_NAME, 'sid-otro-navegador') // existe, pero no viaja en esta petición

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-este-navegador'])
  })

  it('el mismo sid en dos cookies se revoca una sola vez', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-igual')}; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-igual')}`

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-igual'])
  })

  it('las cookies ilegibles, de otra firma o sin sid se ignoran y las legibles se revocan', async () => {
    const otraFirma = await encode({ token: { id: USER, sid: 'sid-ajeno', authAt: Date.now() }, secret: 'otro-secreto', salt: PLAIN_NAME })
    const cookie = [
      `${SECURE_NAME}=basura`,
      `${PLAIN_NAME}=${otraFirma}`,
      `${PLAIN_NAME}.0=${await sealed(PLAIN_NAME, '', { sid: undefined })}`,
      `${PLAIN_NAME}=${await sealed(PLAIN_NAME, '')}`,
      `${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-bueno')}`,
    ].join('; ')

    const response = await POST(request({ cookie }))

    expect(response.status).toBe(200)
    expect(revokedSids()).toEqual(['sid-bueno'])
  })

  it('si falla la escritura de una revocación responde error (y no dice que cerró)', async () => {
    mocks.revokeSession.mockRejectedValueOnce(new Error('mongo caído')).mockResolvedValue(undefined)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-1')}; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, 'sid-2')}`

    const response = await POST(request({ cookie }))

    expect(response.status).toBe(500)
    expect((await response.json()).success).toBe(false)
    // Intenta todas aunque una falle.
    expect(mocks.revokeSession).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })

  it('rechaza un origen ajeno o ausente sin tocar nada', async () => {
    const cookie = `${SECURE_NAME}=${await sealed(SECURE_NAME, 'sid-1')}`

    expect((await POST(request({ origin: 'https://evil.example', cookie }))).status).toBe(403)
    expect((await POST(request({ origin: null, cookie }))).status).toBe(403)
    expect(mocks.revokeSession).not.toHaveBeenCalled()
  })

  it('sin ninguna cookie de sesión válida responde 200 sin escribir', async () => {
    expect((await POST(request())).status).toBe(200)
    expect((await POST(request({ cookie: 'theme=dark' }))).status).toBe(200)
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

  it('revoca el sid de la reconstrucción de Auth.js con base + fragmentos mezclados (nombre que listSessionCookies no ve)', async () => {
    const value = await sealed(PLAIN_NAME, 'sid-mezcla')
    const half = Math.floor(value.length / 2)
    // Un `.abc` suelto (parseInt → NaN) y un nombre con sufijo: SessionStore los concatena.
    const cookie = `${PLAIN_NAME}.1=${value.slice(half)}; ${PLAIN_NAME}.0=${value.slice(0, half)}; ${PLAIN_NAME}X=`

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-mezcla'])
  })

  it('revoca el sid cuando el token solo existe como reconstrucción (base vacía y trozos con nombres raros)', async () => {
    const value = await sealed(PLAIN_NAME, 'sid-raro')
    const half = Math.floor(value.length / 2)
    const cookie = `${PLAIN_NAME}.0=${value.slice(0, half)}; ${PLAIN_NAME}.1x=${value.slice(half)}`

    await POST(request({ cookie }))

    expect(revokedSids()).toEqual(['sid-raro'])
  })

  it('si falla la escritura del sid de la reconstrucción responde 500', async () => {
    mocks.revokeSession.mockRejectedValue(new Error('mongo caído'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const value = await sealed(PLAIN_NAME, 'sid-raro')
    const half = Math.floor(value.length / 2)
    const cookie = `${PLAIN_NAME}.0=${value.slice(0, half)}; ${PLAIN_NAME}.1x=${value.slice(half)}`

    expect((await POST(request({ cookie }))).status).toBe(500)
    spy.mockRestore()
  })

  it('revoca el sid de un token con comillas o espacios Unicode, tal como lo resuelve Auth.js (getToken raw)', async () => {
    const value = await sealed(PLAIN_NAME, 'sid-citado')

    await POST(request({ cookie: `${PLAIN_NAME}="${value}"` }))

    expect(revokedSids()).toEqual(['sid-citado'])
  })
})
