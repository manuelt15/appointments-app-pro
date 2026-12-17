import { beforeEach, describe, expect, it, vi } from 'vitest'

// La consulta de existencia va por el driver: el callback de NextAuth no debe
// depender de un modelo de Mongoose que el adaptador no conoce.
const mocks = vi.hoisted(() => ({ findOne: vi.fn(), revokedFindOne: vi.fn() }))

vi.mock('@/lib/mongodb/client', () => ({
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) =>
        name === 'revokedsessions'
          ? { findOne: mocks.revokedFindOne, createIndex: vi.fn() }
          : { findOne: mocks.findOne },
    }),
  }),
}))

import { jwtWithExistenceCheck, sessionWithAuthAge, userStillExists } from './session-user'

const params = (token: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ token, user: undefined, account: undefined, ...extra }) as never

// Un token con la forma que el servidor acepta: sid propio e inicio reciente.
const live = (extra: Record<string, unknown> = {}) =>
  ({ id: '65a1b2c3d4e5f6071829ab01', sid: 'sid-1', authAt: Date.now() - 1000, ...extra })

const sessionParams = (session: unknown, token: Record<string, unknown>) =>
  ({ session, token } as never)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedFindOne.mockResolvedValue(null)
})

describe('revocación de la sesión al borrar la cuenta', () => {
  it('devuelve null cuando el usuario del token ya no existe', async () => {
    mocks.findOne.mockResolvedValue(null)

    expect(await jwtWithExistenceCheck(params(live()))).toBeNull()
  })

  it('devuelve null también cuando el token trae un id que no es un ObjectId', async () => {
    mocks.findOne.mockResolvedValue(null)

    expect(await jwtWithExistenceCheck(params(live({ id: 'usuario-borrado' })))).toBeNull()
  })

  it('mantiene el token de un usuario vivo, sin tocar nada más', async () => {
    const token = live({ provider: 'credentials', name: 'Ana' })

    expect(await jwtWithExistenceCheck(params(token))).toEqual(token)
  })

  it('en el inicio de sesión copia id y proveedor antes de comprobar', async () => {
    const token: Record<string, unknown> = {}

    const result = await jwtWithExistenceCheck(
      params(token, {
        user: { id: '65a1b2c3d4e5f6071829ab01' },
        account: { provider: 'google' },
      }),
    )

    expect(result).toMatchObject({ id: '65a1b2c3d4e5f6071829ab01', provider: 'google' })
  })

  it('no consulta la base de datos cuando el token no trae id (y no es una sesión válida)', async () => {
    expect(await jwtWithExistenceCheck(params({}))).toBeNull()
    expect(mocks.findOne).not.toHaveBeenCalled()
  })

  it('busca por el índice primario de users, con proyección de _id', async () => {
    await userStillExists('65a1b2c3d4e5f6071829ab01')

    const [filter, options] = mocks.findOne.mock.calls[0]
    expect(filter._id.toString()).toBe('65a1b2c3d4e5f6071829ab01')
    expect(options).toEqual({ projection: { _id: 1 } })
  })

  it('trata como inexistente la cuenta marcada en supresión, sin borrar aún su identidad', async () => {
    // El borrado marca la cuenta antes de tocar nada: el acceso se corta al
    // instante, pero la fila sigue viva para poder terminar la limpieza si algo
    // falla a mitad. Para la sesión, marcada es igual que borrada.
    await userStillExists('65a1b2c3d4e5f6071829ab01')

    const [filter] = mocks.findOne.mock.calls[0]
    expect(filter.deletionStartedAt).toEqual({ $exists: false })
  })
})

describe('antigüedad de la sesión', () => {
  it('al iniciar sesión sella el token con la hora de entrada', async () => {
    const before = Date.now()

    const token = (await jwtWithExistenceCheck(
      params({}, { user: { id: '65a1b2c3d4e5f6071829ab01' } }),
    )) as Record<string, unknown>

    expect(typeof token.authAt).toBe('number')
    expect(token.authAt as number).toBeGreaterThanOrEqual(before)
  })

  it('conserva el sello de la misma sesión en una continuación OAuth', async () => {
    const id = '65a1b2c3d4e5f6071829ab01'
    const authAt = Date.now() - 5 * 60 * 1000
    const previous = { id, authAt, sid: 'sid-previo' }
    expect(await jwtWithExistenceCheck(params({}, { user: { id }, account: { provider: 'google' } }), previous))
      .toMatchObject({ id, authAt, sid: 'sid-previo' })
  })

  it('no vuelve a sellar el token en cada petición: la antigüedad no se reinicia', async () => {
    const token = live({ authAt: Date.now() - 5000 })

    expect(await jwtWithExistenceCheck(params(token))).toEqual(token)
  })

  it('la sesión expone el sello y sigue copiando id y proveedor', () => {
    const session = sessionWithAuthAge(
      sessionParams(
        { user: {}, expires: '2026-12-28T00:00:00.000Z' },
        { id: '65a1b2c3d4e5f6071829ab01', provider: 'credentials', authAt: 1000 },
      ),
    )

    expect(session.user).toMatchObject({
      id: '65a1b2c3d4e5f6071829ab01',
      provider: 'credentials',
      authAt: 1000,
    })
  })

  it('no inventa el sello cuando el token no lo trae', () => {
    const session = sessionWithAuthAge(
      sessionParams({ user: {}, expires: '2026-12-28T00:00:00.000Z' }, { id: 'x' }),
    )

    expect(session.user.authAt).toBeUndefined()
  })
})
