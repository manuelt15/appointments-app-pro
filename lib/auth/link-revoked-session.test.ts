import { beforeEach, describe, expect, it, vi } from 'vitest'

// Reproduce el caso del CISO de 008: la librería decide el vínculo con el JWT de
// la cookie decodificado directamente, sin pasar por el callback `jwt`, y llama
// a `adapter.linkAccount`. La guarda de auth.ts tiene que negarse cuando la
// cookie ya no supera la validación del servidor (revocada, caducada, sin sid).
const mocks = vi.hoisted(() => ({
  config: null as null | Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  cookie: null as null | Record<string, unknown>,
  innerCreateUser: vi.fn(),
  innerLinkAccount: vi.fn(),
  usersFindOne: vi.fn(),
  revokedFindOne: vi.fn(),
}))

vi.mock('next-auth', () => ({
  default: (config: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    mocks.config = config
    return {
      handlers: {},
      signIn: vi.fn(),
      signOut: vi.fn(),
      // `auth()` real: el JWT de la cookie pasa por el callback jwt del servidor.
      auth: async () => {
        if (!mocks.cookie) return null
        const token = await config.callbacks.jwt({ token: { ...mocks.cookie } })
        return token ? { user: { id: token.id, authAt: token.authAt } } : null
      },
    }
  },
}))
vi.mock('next-auth/providers/google', () => ({ default: () => ({}) }))
vi.mock('next-auth/providers/github', () => ({ default: () => ({}) }))
vi.mock('@auth/mongodb-adapter', () => ({
  MongoDBAdapter: () => ({ createUser: mocks.innerCreateUser, linkAccount: mocks.innerLinkAccount }),
}))
vi.mock('@/lib/legal/oauth-consent', () => ({
  consumePrivacyConsent: async () => ({ privacyAcceptedAt: new Date() }),
  enforcePrivacyAtSignUp: vi.fn(),
}))
vi.mock('@/lib/mongodb/client', () => ({
  connectMongoClient: Promise.resolve({}),
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) =>
        name === 'revokedsessions'
          ? { findOne: mocks.revokedFindOne, createIndex: vi.fn(), updateOne: vi.fn() }
          : { findOne: mocks.usersFindOne },
    }),
  }),
}))

const USER = '65a1b2c3d4e5f6071829ab01'
const OTHER = '65a1b2c3d4e5f6071829ab02'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const account = (userId: string) => ({ userId, type: 'oauth', provider: 'github', providerAccountId: 'gh-1' })

type Adapter = { createUser: (u: object) => Promise<{ id: string }>; linkAccount: (a: object) => Promise<unknown> }
let adapter: Adapter

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  mocks.cookie = null
  mocks.usersFindOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedFindOne.mockResolvedValue(null)
  mocks.innerLinkAccount.mockResolvedValue({ linked: true })
  mocks.innerCreateUser.mockImplementation(async (u: object) => ({ ...u, id: OTHER }))
  await import('@/auth')
  adapter = mocks.config!.adapter
})

describe('008: la vinculación comparte la validación de la sesión', () => {
  it('cuenta existente + cookie con sid REVOCADO + callback OAuth de otro proveedor: no vincula', async () => {
    mocks.cookie = { id: USER, sid: 'sid-revocada', authAt: Date.now() - MINUTE }
    mocks.revokedFindOne.mockResolvedValue({ _id: 'sid-revocada' })

    await expect(adapter.linkAccount(account(USER))).rejects.toThrow('A recent sign-in is required')
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('cookie caducada (pasada su vida máxima): no vincula', async () => {
    mocks.cookie = { id: USER, sid: 'sid-vieja', authAt: Date.now() - 31 * DAY }

    await expect(adapter.linkAccount(account(USER))).rejects.toThrow()
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('cookie sin sid (anterior a la revocación): no vincula', async () => {
    mocks.cookie = { id: USER, authAt: Date.now() - MINUTE }

    await expect(adapter.linkAccount(account(USER))).rejects.toThrow()
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('sin cookie y sin alta nueva en esta petición: no vincula', async () => {
    await expect(adapter.linkAccount(account(USER))).rejects.toThrow()
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('sesión viva de OTRO usuario: no vincula a esta cuenta', async () => {
    mocks.cookie = { id: OTHER, sid: 'sid-otro', authAt: Date.now() - MINUTE }

    await expect(adapter.linkAccount(account(USER))).rejects.toThrow()
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('sesión viva del mismo usuario y entrada reciente: vincula', async () => {
    mocks.cookie = { id: USER, sid: 'sid-viva', authAt: Date.now() - 2 * MINUTE }

    await expect(adapter.linkAccount(account(USER))).resolves.toBeTruthy()
    expect(mocks.innerLinkAccount).toHaveBeenCalledTimes(1)
  })

  it('sesión viva pero de hace más de diez minutos: no vincula', async () => {
    mocks.cookie = { id: USER, sid: 'sid-viva', authAt: Date.now() - 11 * MINUTE }

    await expect(adapter.linkAccount(account(USER))).rejects.toThrow()
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('alta inicial: la cuenta creada en esta misma petición se vincula sin sesión previa, una sola vez', async () => {
    const created = await adapter.createUser({ email: 'nueva@example.com' })

    await expect(adapter.linkAccount(account(created.id))).resolves.toBeTruthy()
    expect(mocks.innerLinkAccount).toHaveBeenCalledTimes(1)
    // El permiso se gasta: no vale para vincular otra cuenta después.
    await expect(adapter.linkAccount(account(created.id))).rejects.toThrow()
    expect(mocks.innerLinkAccount).toHaveBeenCalledTimes(1)
  })
})
