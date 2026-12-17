import { beforeEach, describe, expect, it, vi } from 'vitest'

// `events.signOut` de auth.ts es la segunda red del cierre de sesión (008): el
// cierre que ve el usuario sale de `POST /api/session/logout`, pero un
// `signOut()` directo o de otro cliente tiene que dejar apuntada la revocación
// igual. Sin este test, quitar el evento deja la suite en verde.
const mocks = vi.hoisted(() => ({
  config: null as null | Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  usersFindOne: vi.fn(),
  revokedFindOne: vi.fn(),
  revokedUpdateOne: vi.fn(),
  revokedCreateIndex: vi.fn(),
}))

vi.mock('next-auth', () => ({
  default: (config: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    mocks.config = config
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }
  },
}))
vi.mock('next-auth/providers/google', () => ({ default: () => ({ id: 'google' }) }))
vi.mock('next-auth/providers/github', () => ({ default: () => ({ id: 'github' }) }))
vi.mock('@auth/mongodb-adapter', () => ({ MongoDBAdapter: () => ({}) }))
vi.mock('@/lib/legal/oauth-consent', () => ({
  consumePrivacyConsent: vi.fn(),
  enforcePrivacyAtSignUp: vi.fn(),
}))
vi.mock('@/lib/mongodb/client', () => ({
  connectMongoClient: vi.fn(async () => ({})),
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) =>
        name === 'revokedsessions'
          ? {
              findOne: mocks.revokedFindOne,
              updateOne: mocks.revokedUpdateOne,
              createIndex: mocks.revokedCreateIndex,
            }
          : { findOne: mocks.usersFindOne },
    }),
  }),
}))

import '@/auth'
import { revocationEndsAt } from '@/lib/auth/session-lifetime'

beforeEach(() => {
  mocks.revokedUpdateOne.mockReset().mockResolvedValue({ acknowledged: true })
  mocks.revokedFindOne.mockReset().mockResolvedValue(null)
  mocks.revokedCreateIndex.mockReset().mockResolvedValue('revokedsessions_expiresAt_ttl')
})

describe('auth.ts engancha el cierre de sesion', () => {
  it('el evento signOut de Auth.js apunta el sid con la caducidad de la sesion (inicio + vida + tolerancia)', async () => {
    const events = mocks.config?.events as { signOut?: (message: object) => Promise<void> } | undefined
    expect(typeof events?.signOut).toBe('function')

    const authAt = Date.now() - 60_000
    await events!.signOut!({ token: { id: 'u1', sid: 'sid-cerrada', authAt } })

    expect(mocks.revokedUpdateOne).toHaveBeenCalledTimes(1)
    const [filter, update, options] = mocks.revokedUpdateOne.mock.calls[0]
    // La fila solo lleva _id (=sid) y expiresAt: sin userId (008, ronda 2).
    expect(filter).toEqual({ _id: 'sid-cerrada' })
    expect(Object.keys(update.$setOnInsert)).toEqual(['expiresAt'])
    expect((update.$setOnInsert.expiresAt as Date).getTime()).toBe(revocationEndsAt(authAt))
    expect(options).toEqual({ upsert: true })
  })
})
