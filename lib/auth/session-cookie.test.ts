import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encode } from 'next-auth/jwt'

// Cookies de sesión REALES (JWE firmado con el secreto) para probar la
// selección de nombre y la validación; solo la base de datos es un doble.
const mocks = vi.hoisted(() => ({ usersFindOne: vi.fn(), revokedFindOne: vi.fn() }))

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

import { resolveSessionCookie, sessionCookieIsSecure } from './session-cookie'

const SECRET = 'secreto-de-prueba'
const SECURE_NAME = '__Secure-authjs.session-token'
const PLAIN_NAME = 'authjs.session-token'
const USER = '65a1b2c3d4e5f6071829ab01'
const MINUTE = 60 * 1000

async function sealed(name: string, token: Record<string, unknown>) {
  return encode({ token: { sub: USER, id: USER, ...token }, secret: SECRET, salt: name })
}
const live = (sid: string, extra: Record<string, unknown> = {}) => ({ sid, authAt: Date.now() - MINUTE, ...extra })

beforeEach(() => {
  vi.clearAllMocks()
  process.env.AUTH_SECRET = SECRET
  mocks.usersFindOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedFindOne.mockResolvedValue(null)
})

describe('sessionCookieIsSecure: la misma regla que Auth.js (init.js:69, env.js createActionURL)', () => {
  it('https por X-Forwarded-Proto → seguro; http → normal', () => {
    expect(sessionCookieIsSecure({ forwardedProto: 'https', fallbackProtocol: 'http:' })).toBe(true)
    expect(sessionCookieIsSecure({ forwardedProto: 'http', fallbackProtocol: 'https:' })).toBe(false)
  })

  it('sin cabecera, manda el protocolo de la petición', () => {
    expect(sessionCookieIsSecure({ forwardedProto: null, fallbackProtocol: 'https:' })).toBe(true)
    expect(sessionCookieIsSecure({ forwardedProto: null, fallbackProtocol: 'http:' })).toBe(false)
  })

  it('AUTH_URL / NEXTAUTH_URL manda sobre la cabecera, como en Auth.js', () => {
    expect(sessionCookieIsSecure({ envUrl: 'https://app.example', forwardedProto: 'http', fallbackProtocol: 'http:' })).toBe(true)
    expect(sessionCookieIsSecure({ envUrl: 'http://localhost:3000', forwardedProto: 'https', fallbackProtocol: 'https:' })).toBe(false)
  })
})

describe('resolveSessionCookie: una selección, una decodificación, una validación', () => {
  it('con las dos cookies presentes elige la segura en https y la normal en http', async () => {
    const header = `${SECURE_NAME}=${await sealed(SECURE_NAME, live('sid-segura'))}; ${PLAIN_NAME}=${await sealed(PLAIN_NAME, live('sid-normal'))}`

    expect((await resolveSessionCookie(header, true))?.valid?.sid).toBe('sid-segura')
    expect((await resolveSessionCookie(header, false))?.valid?.sid).toBe('sid-normal')
  })

  it('no prueba la otra: en https solo con la cookie normal no hay sesión', async () => {
    const header = `${PLAIN_NAME}=${await sealed(PLAIN_NAME, live('sid-normal'))}`

    expect(await resolveSessionCookie(header, true)).toBeNull()
  })

  it('lee una cookie fragmentada (.0, .1) con el nombre elegido', async () => {
    const value = await sealed(SECURE_NAME, live('sid-fragmentada'))
    const half = Math.floor(value.length / 2)
    const header = `${SECURE_NAME}.0=${value.slice(0, half)}; ${SECURE_NAME}.1=${value.slice(half)}`

    expect((await resolveSessionCookie(header, true))?.valid?.sid).toBe('sid-fragmentada')
  })

  it('devuelve sid, authAt y userId del token validado', async () => {
    const authAt = Date.now() - 3 * MINUTE
    const header = `${PLAIN_NAME}=${await sealed(PLAIN_NAME, { sid: 'sid-1', authAt })}`

    expect((await resolveSessionCookie(header, false))?.valid).toEqual({ sid: 'sid-1', authAt, userId: USER })
  })

  it('un token con firma ajena no se decodifica', async () => {
    const header = `${PLAIN_NAME}=${await encode({ token: { sub: USER, id: USER, ...live('x') }, secret: 'otro-secreto', salt: PLAIN_NAME })}`

    expect(await resolveSessionCookie(header, false)).toBeNull()
  })

  it('valida el token elegido: sin sid, sin authAt, caducado, revocado o sin usuario → valid null', async () => {
    const check = async (token: Record<string, unknown>) =>
      (await resolveSessionCookie(`${PLAIN_NAME}=${await sealed(PLAIN_NAME, token)}`, false))?.valid

    expect(await check({ authAt: Date.now() })).toBeNull()
    expect(await check({ sid: 'x' })).toBeNull()
    expect(await check({ sid: 'x', authAt: Date.now() - 31 * 24 * 60 * MINUTE })).toBeNull()

    mocks.revokedFindOne.mockResolvedValue({ _id: 'x' })
    expect(await check(live('x'))).toBeNull()

    mocks.revokedFindOne.mockResolvedValue(null)
    mocks.usersFindOne.mockResolvedValue(null)
    expect(await check(live('x'))).toBeNull()
  })

  it('isLink refleja la decisión de la librería: el sub de la cookie elegida existe, aunque la sesión esté revocada', async () => {
    mocks.revokedFindOne.mockResolvedValue({ _id: 'x' })
    const resolved = await resolveSessionCookie(`${PLAIN_NAME}=${await sealed(PLAIN_NAME, live('x'))}`, false)

    expect(resolved).toMatchObject({ isLink: true, valid: null })
  })

  it('un usuario que ya no existe no es un vínculo', async () => {
    mocks.usersFindOne.mockResolvedValue(null)
    const resolved = await resolveSessionCookie(`${PLAIN_NAME}=${await sealed(PLAIN_NAME, live('x'))}`, false)

    expect(resolved).toMatchObject({ isLink: false, valid: null })
  })
})
