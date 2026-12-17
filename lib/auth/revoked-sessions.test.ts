import { beforeEach, describe, expect, it, vi } from 'vitest'

// Dos colecciones con dobles propios: `users` (existencia de la cuenta) y
// `revokedsessions` (lista de sesiones cerradas).
const mocks = vi.hoisted(() => ({
  usersFindOne: vi.fn(),
  revokedFindOne: vi.fn(),
  revokedUpdateOne: vi.fn(),
  collection: vi.fn(),
}))

vi.mock('@/lib/mongodb/client', () => ({
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) => {
        mocks.collection(name)
        return name === 'revokedsessions'
          ? { findOne: mocks.revokedFindOne, updateOne: mocks.revokedUpdateOne }
          : { findOne: mocks.usersFindOne }
      },
    }),
  }),
}))

import { jwtWithExistenceCheck, revokeSessionOnSignOut } from './session-user'
import { SESSION_MAX_AGE_SECONDS } from './session-lifetime'
import { RevokedSession } from '@/lib/mongodb/models/RevokedSession'
import { authConfig } from '@/auth.config'

const USER = '65a1b2c3d4e5f6071829ab01'
const params = (token: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ token, user: undefined, account: undefined, ...extra }) as never

// Una sesión está revocada si su sid está en la lista.
const revokedSids = new Set<string>()

beforeEach(() => {
  vi.clearAllMocks()
  revokedSids.clear()
  mocks.usersFindOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedFindOne.mockImplementation(async (filter: { _id: string }) =>
    revokedSids.has(filter._id) ? { _id: filter._id } : null,
  )
  mocks.revokedUpdateOne.mockImplementation(async (filter: { _id: string }) => {
    revokedSids.add(filter._id)
    return { acknowledged: true }
  })
})

describe('008: cerrar sesión revoca solo esa sesión', () => {
  it('el token revocado da null', async () => {
    revokedSids.add('sid-copiada')

    expect(await jwtWithExistenceCheck(params({ id: USER, sid: 'sid-copiada' }))).toBeNull()
  })

  it('otro token del mismo usuario sigue vivo', async () => {
    revokedSids.add('sid-copiada')
    const otro = { id: USER, sid: 'sid-del-movil' }

    expect(await jwtWithExistenceCheck(params(otro))).toEqual(otro)
  })

  it('un token sin revocar sigue vivo', async () => {
    const token = { id: USER, sid: 'sid-viva' }

    expect(await jwtWithExistenceCheck(params(token))).toEqual(token)
  })

  it('el signOut del servidor escribe la revocación de esa sesión, con caducidad', async () => {
    const before = Date.now()

    await revokeSessionOnSignOut({ token: { id: USER, sid: 'sid-a-cerrar' } })

    expect(mocks.revokedUpdateOne).toHaveBeenCalledTimes(1)
    const [filter, update, options] = mocks.revokedUpdateOne.mock.calls[0]
    expect(filter).toEqual({ _id: 'sid-a-cerrar' })
    expect(update.$setOnInsert.userId).toBe(USER)
    const expiresAt = update.$setOnInsert.expiresAt as Date
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + SESSION_MAX_AGE_SECONDS * 1000)
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SESSION_MAX_AGE_SECONDS * 1000)
    expect(options).toEqual({ upsert: true })
  })

  it('de punta a punta: tras cerrar sesión la copia da null y la otra sesión sigue', async () => {
    const copia = { id: USER, sid: 'sid-1' }
    const otra = { id: USER, sid: 'sid-2' }

    await revokeSessionOnSignOut({ token: copia })

    expect(await jwtWithExistenceCheck(params({ ...copia }))).toBeNull()
    expect(await jwtWithExistenceCheck(params({ ...otra }))).toEqual(otra)
  })

  it('el inicio de sesión sella un sid propio, distinto en cada inicio', async () => {
    const a = (await jwtWithExistenceCheck(params({}, { user: { id: USER } }))) as Record<string, unknown>
    const b = (await jwtWithExistenceCheck(params({}, { user: { id: USER } }))) as Record<string, unknown>

    expect(typeof a.sid).toBe('string')
    expect(typeof b.sid).toBe('string')
    expect(a.sid).not.toBe(b.sid)
  })

  it('el sid no cambia entre peticiones de la misma sesión', async () => {
    const token = { id: USER, sid: 'sid-estable' }

    expect(((await jwtWithExistenceCheck(params(token))) as Record<string, unknown>).sid).toBe('sid-estable')
  })

  it('token antiguo sin sid: sigue vivo (caduca solo) y recibe un sid, desde entonces revocable', async () => {
    const legado = { id: USER }

    const upgraded = (await jwtWithExistenceCheck(params(legado))) as Record<string, unknown>

    expect(upgraded).not.toBeNull()
    expect(typeof upgraded.sid).toBe('string')
    await revokeSessionOnSignOut({ token: upgraded })
    expect(await jwtWithExistenceCheck(params({ ...upgraded }))).toBeNull()
  })

  it('un signOut con token sin sid no escribe nada ni falla', async () => {
    await revokeSessionOnSignOut({ token: { id: USER } })
    await revokeSessionOnSignOut({ token: null })
    await revokeSessionOnSignOut({})

    expect(mocks.revokedUpdateOne).not.toHaveBeenCalled()
  })

  it('un token revocado no consulta ni siquiera la cuenta', async () => {
    revokedSids.add('sid-x')

    await jwtWithExistenceCheck(params({ id: USER, sid: 'sid-x' }))

    expect(mocks.usersFindOne).not.toHaveBeenCalled()
  })

  it('la lista caduca sola: el modelo declara el índice TTL', () => {
    const indexes = RevokedSession.schema.indexes()

    expect(indexes).toContainEqual([{ expiresAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })])
  })

  it('la vida de la sesión es explícita y es la que usa la lista', () => {
    expect(authConfig.session.maxAge).toBe(SESSION_MAX_AGE_SECONDS)
  })
})
