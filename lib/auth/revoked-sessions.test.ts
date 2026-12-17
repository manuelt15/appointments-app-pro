import { beforeEach, describe, expect, it, vi } from 'vitest'

// Dos colecciones con dobles propios: `users` (existencia de la cuenta) y
// `revokedsessions` (lista de sesiones cerradas).
const mocks = vi.hoisted(() => ({
  usersFindOne: vi.fn(),
  revokedFindOne: vi.fn(),
  revokedUpdateOne: vi.fn(),
  revokedCreateIndex: vi.fn(),
  collection: vi.fn(),
}))

vi.mock('@/lib/mongodb/client', () => ({
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) => {
        mocks.collection(name)
        return name === 'revokedsessions'
          ? {
              findOne: mocks.revokedFindOne,
              updateOne: mocks.revokedUpdateOne,
              createIndex: mocks.revokedCreateIndex,
            }
          : { findOne: mocks.usersFindOne }
      },
    }),
  }),
}))

import {
  SESSION_CLOCK_TOLERANCE_SECONDS,
  SESSION_MAX_AGE_SECONDS,
} from './session-lifetime'
import { authConfig } from '@/auth.config'

type SessionUser = typeof import('./session-user')
type Revoked = typeof import('./revoked-sessions')

const USER = '65a1b2c3d4e5f6071829ab01'
const DAY = 24 * 60 * 60 * 1000
const MAX_AGE_MS = SESSION_MAX_AGE_SECONDS * 1000
const params = (token: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ token, user: undefined, account: undefined, ...extra }) as never

// Una sesión está revocada si su sid está en la lista.
const revokedSids = new Set<string>()
const now = () => Date.now()
const live = (sid: string, extra: Record<string, unknown> = {}) => ({
  id: USER,
  sid,
  authAt: now() - 1000,
  ...extra,
})

let sessionUser: SessionUser
let revoked: Revoked

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  revokedSids.clear()
  mocks.usersFindOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedCreateIndex.mockResolvedValue('revokedsessions_expiresAt_ttl')
  mocks.revokedFindOne.mockImplementation(async (filter: { _id: string }) =>
    revokedSids.has(filter._id) ? { _id: filter._id } : null,
  )
  mocks.revokedUpdateOne.mockImplementation(async (filter: { _id: string }) => {
    revokedSids.add(filter._id)
    return { acknowledged: true }
  })
  sessionUser = await import('./session-user')
  revoked = await import('./revoked-sessions')
})

describe('008: cerrar sesión revoca solo esa sesión', () => {
  it('el token revocado da null', async () => {
    revokedSids.add('sid-copiada')

    expect(await sessionUser.jwtWithExistenceCheck(params(live('sid-copiada')))).toBeNull()
  })

  it('otro token del mismo usuario sigue vivo', async () => {
    revokedSids.add('sid-copiada')
    const otro = live('sid-del-movil')

    expect(await sessionUser.jwtWithExistenceCheck(params(otro))).toEqual(otro)
  })

  it('un token sin revocar sigue vivo', async () => {
    const token = live('sid-viva')

    expect(await sessionUser.jwtWithExistenceCheck(params(token))).toEqual(token)
  })

  it('de punta a punta: tras cerrar sesión la copia da null y la otra sesión sigue', async () => {
    const copia = live('sid-1')
    const otra = live('sid-2')

    await revoked.revokeSession(copia)

    expect(await sessionUser.jwtWithExistenceCheck(params({ ...copia }))).toBeNull()
    expect(await sessionUser.jwtWithExistenceCheck(params({ ...otra }))).toEqual(otra)
  })

  it('un token revocado no consulta ni siquiera la cuenta', async () => {
    revokedSids.add('sid-x')

    await sessionUser.jwtWithExistenceCheck(params(live('sid-x')))

    expect(mocks.usersFindOne).not.toHaveBeenCalled()
  })
})

describe('008: vida absoluta de la sesión', () => {
  it('una cookie renovada por el proxy no pasa de inicio + vida máxima', async () => {
    // El proxy de edge renueva `exp` sin consultar la base: el token viaja con
    // un `exp` lejano, pero la sesión empezó hace más de 30 días.
    const renovada = { ...live('sid-vieja'), authAt: now() - MAX_AGE_MS - 1000, exp: Math.floor(now() / 1000) + 99999 }

    expect(await sessionUser.jwtWithExistenceCheck(params(renovada))).toBeNull()
  })

  it('una sesión dentro de su vida máxima sigue', async () => {
    const token = { ...live('sid-casi'), authAt: now() - MAX_AGE_MS + DAY }

    expect(await sessionUser.jwtWithExistenceCheck(params(token))).toEqual(token)
  })

  it('el proxy de edge también rechaza una sesión pasada de su vida máxima, sin base de datos', () => {
    const jwt = authConfig.callbacks.jwt as (p: unknown) => unknown
    const vieja = { ...live('sid-vieja'), authAt: now() - MAX_AGE_MS - 1000 }

    expect(jwt(params(vieja))).toBeNull()
    expect(jwt(params(live('sid-ok')))).toMatchObject({ sid: 'sid-ok' })
    expect(mocks.collection).not.toHaveBeenCalled()
  })

  it('la vida de la sesión es explícita y es la que usa la lista', () => {
    expect(authConfig.session.maxAge).toBe(SESSION_MAX_AGE_SECONDS)
  })
})

describe('008: tokens anteriores y sid solo al iniciar sesión', () => {
  it('un token sin sid vuelve a iniciar sesión (null) sin consultar la base', async () => {
    expect(await sessionUser.jwtWithExistenceCheck(params({ id: USER, authAt: now() - 1000 }))).toBeNull()
    expect(mocks.usersFindOne).not.toHaveBeenCalled()
  })

  it('un token sin inicio (authAt) vuelve a iniciar sesión (null)', async () => {
    expect(await sessionUser.jwtWithExistenceCheck(params({ id: USER, sid: 'sid-sin-inicio' }))).toBeNull()
  })

  it('un token sin id ni sid es null y no consulta la base', async () => {
    expect(await sessionUser.jwtWithExistenceCheck(params({}))).toBeNull()
    expect(mocks.usersFindOne).not.toHaveBeenCalled()
  })

  it('una renovación nunca crea ni cambia el sid', async () => {
    const token = live('sid-estable')

    const renovado = (await sessionUser.jwtWithExistenceCheck(params(token))) as Record<string, unknown>

    expect(renovado.sid).toBe('sid-estable')
    expect(await sessionUser.jwtWithExistenceCheck(params({ id: USER, authAt: now() - 1000 }))).toBeNull()
  })

  it('el inicio de sesión sella un sid propio y el inicio, distinto en cada entrada', async () => {
    const before = now()
    const a = (await sessionUser.jwtWithExistenceCheck(params({}, { user: { id: USER } }))) as Record<string, unknown>
    const b = (await sessionUser.jwtWithExistenceCheck(params({}, { user: { id: USER } }))) as Record<string, unknown>

    expect(typeof a.sid).toBe('string')
    expect(a.sid).not.toBe(b.sid)
    expect(a.authAt as number).toBeGreaterThanOrEqual(before)
  })

  it('la continuación OAuth (vínculo) conserva el MISMO sid y el mismo inicio', async () => {
    const authAt = now() - 5 * 60 * 1000
    const token = (await sessionUser.jwtWithExistenceCheck(
      params({}, { user: { id: USER }, account: { provider: 'google' } }),
      { id: USER, authAt, sid: 'sid-previo' },
    )) as Record<string, unknown>

    expect(token.authAt).toBe(authAt)
    expect(token.sid).toBe('sid-previo')
  })

  it('un inicio de sesión real (sin sesión previa ni vínculo) estrena sid', async () => {
    const authAt = now() - 5 * 60 * 1000
    const sinSid = (await sessionUser.jwtWithExistenceCheck(
      params({}, { user: { id: USER }, account: { provider: 'google' } }),
      { id: USER, authAt },
    )) as Record<string, unknown>
    const real = (await sessionUser.jwtWithExistenceCheck(
      params({}, { user: { id: USER }, account: { provider: 'google' } }),
    )) as Record<string, unknown>

    expect(real.sid).toEqual(expect.any(String))
    expect(sinSid.sid).toEqual(expect.any(String))
  })

  it('un VÍNCULO sin continuidad demostrada devuelve null (no sella sid nuevo)', async () => {
    const authAt = now() - 5 * 60 * 1000
    const link = (previous?: { id: string; authAt?: number; sid?: string }) =>
      sessionUser.jwtWithExistenceCheck(
        params({}, { user: { id: USER }, account: { provider: 'github' } }),
        previous,
        true,
      )

    expect(await link(undefined)).toBeNull()
    expect(await link({ id: 'otro', authAt, sid: 'sid-de-otro' })).toBeNull()
    expect(await link({ id: USER, authAt })).toBeNull()
    expect(await link({ id: USER, sid: 'sid-sin-inicio' })).toBeNull()
  })

  it('un vínculo con continuidad demostrada conserva sid y authAt', async () => {
    const authAt = now() - 5 * 60 * 1000

    const token = await sessionUser.jwtWithExistenceCheck(
      params({}, { user: { id: USER }, account: { provider: 'github' } }),
      { id: USER, authAt, sid: 'sid-viva' },
      true,
    )

    expect(token).toMatchObject({ id: USER, authAt, sid: 'sid-viva' })
  })

  it('caso del CISO: copia de la cookie anterior al vínculo, logout de la sesión continuada: la copia queda rechazada', async () => {
    const original = live('sid-original')
    // Vínculo OAuth: Auth.js pasa `user` al callback y la sesión sigue siendo la misma.
    const continuada = (await sessionUser.jwtWithExistenceCheck(
      params({}, { user: { id: USER }, account: { provider: 'github' } }),
      { id: USER, authAt: original.authAt, sid: original.sid },
    )) as Record<string, unknown>

    await revoked.revokeSession(continuada)

    expect(await sessionUser.jwtWithExistenceCheck(params({ ...original }))).toBeNull()
    expect(await sessionUser.jwtWithExistenceCheck(params({ ...continuada }))).toBeNull()
  })
})

describe('008: la fila de revocación', () => {
  it('guarda solo sid y expiresAt = inicio + vida máxima + tolerancia, no ahora + vida', async () => {
    const authAt = now() - 10 * DAY

    await revoked.revokeSession({ id: USER, sid: 'sid-a-cerrar', authAt })

    expect(mocks.revokedUpdateOne).toHaveBeenCalledTimes(1)
    const [filter, update, options] = mocks.revokedUpdateOne.mock.calls[0]
    expect(filter).toEqual({ _id: 'sid-a-cerrar' })
    expect(Object.keys(update.$setOnInsert)).toEqual(['expiresAt'])
    expect((update.$setOnInsert.expiresAt as Date).getTime()).toBe(
      authAt + MAX_AGE_MS + SESSION_CLOCK_TOLERANCE_SECONDS * 1000,
    )
    expect(options).toEqual({ upsert: true })
  })

  it('una sesión ya caducada no escribe nada y no falla', async () => {
    await revoked.revokeSession({ id: USER, sid: 'sid-muerta', authAt: now() - MAX_AGE_MS - 60_000 })

    expect(mocks.revokedUpdateOne).not.toHaveBeenCalled()
  })

  it('un token sin sid o sin inicio no escribe nada', async () => {
    await revoked.revokeSession({ id: USER, authAt: now() })
    await revoked.revokeSession({ id: USER, sid: 'x' })
    await revoked.revokeSession(null)

    expect(mocks.revokedUpdateOne).not.toHaveBeenCalled()
  })

  it('si la escritura falla, revokeSession rechaza: el llamador no puede dar el cierre por hecho', async () => {
    mocks.revokedUpdateOne.mockRejectedValue(new Error('mongo caído'))

    await expect(revoked.revokeSession(live('sid-a'))).rejects.toThrow('mongo caído')
  })

  it('el evento signOut del servidor (segunda red) escribe la misma revocación', async () => {
    const authAt = now() - DAY

    await revoked.revokeSessionOnSignOut({ token: { id: USER, sid: 'sid-evento', authAt } })

    const [filter, update] = mocks.revokedUpdateOne.mock.calls[0]
    expect(filter).toEqual({ _id: 'sid-evento' })
    expect((update.$setOnInsert.expiresAt as Date).getTime()).toBe(
      authAt + MAX_AGE_MS + SESSION_CLOCK_TOLERANCE_SECONDS * 1000,
    )
  })

  it('el evento signOut sin token o con token sin sid no escribe ni falla', async () => {
    await revoked.revokeSessionOnSignOut({ token: { id: USER } })
    await revoked.revokeSessionOnSignOut({ token: null })
    await revoked.revokeSessionOnSignOut({ session: undefined })

    expect(mocks.revokedUpdateOne).not.toHaveBeenCalled()
  })
})

describe('008: el índice TTL lo instala el runtime', () => {
  it('el primer uso de escritura crea el índice TTL {expiresAt:1}, expireAfterSeconds 0, y no lo repite', async () => {
    await revoked.revokeSession(live('sid-1'))
    await revoked.revokeSession(live('sid-2'))

    expect(mocks.revokedCreateIndex).toHaveBeenCalledTimes(1)
    expect(mocks.revokedCreateIndex).toHaveBeenCalledWith(
      { expiresAt: 1 },
      expect.objectContaining({ expireAfterSeconds: 0, name: 'revokedsessions_expiresAt_ttl' }),
    )
  })

  it('el primer uso de lectura (el callback jwt) también lo asegura', async () => {
    await sessionUser.jwtWithExistenceCheck(params(live('sid-lectura')))

    expect(mocks.revokedCreateIndex).toHaveBeenCalledTimes(1)
  })

  it('si crear el índice falla, la revocación se escribe igual y se reintenta en el siguiente uso', async () => {
    mocks.revokedCreateIndex.mockRejectedValueOnce(new Error('sin permiso'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await revoked.revokeSession(live('sid-1'))
    await revoked.revokeSession(live('sid-2'))

    expect(mocks.revokedUpdateOne).toHaveBeenCalledTimes(2)
    expect(mocks.revokedCreateIndex).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })
})
