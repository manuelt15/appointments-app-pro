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
  getToken: vi.fn(),
  cookieHeader: '',
  requestHeaders: {} as Record<string, string>,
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
// El jwt de auth.ts lee la cookie vigente (`next/headers`) para distinguir vínculo de inicio real.
vi.mock('next/headers', () => ({
  cookies: async () => ({ toString: () => mocks.cookieHeader }),
  headers: async () => new Headers(mocks.requestHeaders),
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
const SECRET = 'secreto-de-prueba-vinculo'
const SECURE_NAME = '__Secure-authjs.session-token'
const PLAIN_NAME = 'authjs.session-token'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
let privacyOAuthAttempt!: typeof import('@/lib/legal/privacy-consent').privacyOAuthAttempt
const account = (userId: string) => ({ userId, type: 'oauth', provider: 'github', providerAccountId: 'gh-1' })

// Una cookie de sesión REAL (JWE) con el nombre dado: la misma que Auth.js emitiría.
async function cookieFor(name: string, token: Record<string, unknown>) {
  const { encode } = await import('next-auth/jwt')
  const id = String(token.id)
  return `${name}=${await encode({ token: { sub: id, ...token }, secret: SECRET, salt: name })}`
}

type Adapter = { createUser: (u: object) => Promise<{ id: string }>; linkAccount: (a: object) => Promise<unknown> }
let adapter: Adapter

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  mocks.cookie = null
  mocks.usersFindOne.mockResolvedValue({ _id: 'row' })
  mocks.revokedFindOne.mockResolvedValue(null)
  mocks.getToken.mockReset()
  mocks.getToken.mockResolvedValue(null)
  mocks.cookieHeader = ''
  mocks.requestHeaders = { 'x-forwarded-proto': 'https' }
  process.env.AUTH_SECRET = SECRET
  delete process.env.AUTH_URL
  delete process.env.NEXTAUTH_URL
  mocks.innerLinkAccount.mockResolvedValue({ linked: true })
  mocks.innerCreateUser.mockImplementation(async (u: object) => ({ ...u, id: OTHER }))
  // Misma instancia del módulo (y de su AsyncLocalStorage) que verá auth.ts.
  privacyOAuthAttempt = (await import('@/lib/legal/privacy-consent')).privacyOAuthAttempt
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

  it('alta inicial: la cuenta creada en este intento se vincula sin sesión previa, una sola vez', async () => {
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-1', proof: 'p' }, async () => {
      const created = await adapter.createUser({ email: 'nueva@example.com' })

      await expect(adapter.linkAccount(account(created.id))).resolves.toBeTruthy()
      expect(mocks.innerLinkAccount).toHaveBeenCalledTimes(1)
      // El permiso se gasta: no vale para vincular otra cuenta después.
      await expect(adapter.linkAccount(account(created.id))).rejects.toThrow()
      expect(mocks.innerLinkAccount).toHaveBeenCalledTimes(1)
    })
  })

  it('la marca de alta no vale para otro proveedor ni para otro intento', async () => {
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-1', proof: 'p' }, async () => {
      await adapter.createUser({ email: 'nueva@example.com' })
    })

    // Mismo usuario creado, pero el vínculo llega con otro proveedor / otro state.
    await privacyOAuthAttempt.run({ provider: 'google', state: 'state-1', proof: 'p' }, async () => {
      await expect(adapter.linkAccount({ ...account(OTHER), provider: 'google' })).rejects.toThrow()
    })
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-2', proof: 'p' }, async () => {
      await expect(adapter.linkAccount(account(OTHER))).rejects.toThrow()
    })
    // Y fuera de cualquier intento OAuth tampoco.
    await expect(adapter.linkAccount(account(OTHER))).rejects.toThrow()
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('el proveedor de la cuenta debe coincidir con el del intento aunque el usuario sea el creado', async () => {
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-1', proof: 'p' }, async () => {
      await adapter.createUser({ email: 'nueva@example.com' })

      await expect(adapter.linkAccount({ ...account(OTHER), provider: 'google' })).rejects.toThrow()
      expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
    })
  })
})

describe('008: continuidad del vínculo OAuth en el callback jwt de auth.ts', () => {
  it('con una sesión viva del mismo usuario, la continuación conserva sid y authAt de la cookie', async () => {
    const authAt = Date.now() - 2 * MINUTE
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: USER, sid: 'sid-A', authAt })

    const token = await mocks.config!.callbacks.jwt({
      token: {},
      user: { id: USER },
      account: { provider: 'github' },
    })

    expect(token).toMatchObject({ id: USER, sid: 'sid-A', authAt })
  })

  it('sin sesión viva (cookie revocada): es un VÍNCULO sin continuidad y el callback devuelve null', async () => {
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: USER, sid: 'sid-revocada', authAt: Date.now() - 2 * MINUTE })
    mocks.revokedFindOne.mockResolvedValue({ _id: 'sid-revocada' })

    const token = await mocks.config!.callbacks.jwt({
      token: {},
      user: { id: USER },
      account: { provider: 'github' },
    })

    expect(token).toBeNull()
  })

  it('revocación intercalada: la sesión se revoca entre linkAccount y jwt → null', async () => {
    // La cookie es válida cuando se vincula y pasa a revocada antes del callback.
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: USER, sid: 'sid-A', authAt: Date.now() - 2 * MINUTE })
    mocks.revokedFindOne.mockResolvedValueOnce(null).mockResolvedValue({ _id: 'sid-A' })

    const first = await mocks.config!.callbacks.jwt({ token: { id: USER, sid: 'sid-A', authAt: Date.now() - 2 * MINUTE } })
    expect(first).not.toBeNull()
    const token = await mocks.config!.callbacks.jwt({
      token: {},
      user: { id: USER },
      account: { provider: 'github' },
    })

    expect(token).toBeNull()
  })

  it('una cookie de OTRO usuario no se hereda: devuelve null', async () => {
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: OTHER, sid: 'sid-otro', authAt: Date.now() - 2 * MINUTE })

    const token = await mocks.config!.callbacks.jwt({
      token: {},
      user: { id: USER },
      account: { provider: 'github' },
    })

    expect(token).toBeNull()
  })

  it('un inicio de sesión real (sin cookie previa) sella sid y authAt nuevos', async () => {
    const token = await mocks.config!.callbacks.jwt({
      token: {},
      user: { id: USER },
      account: { provider: 'github' },
    })

    expect(token).toMatchObject({ id: USER, sid: expect.any(String), authAt: expect.any(Number) })
  })

  it('una cookie de una cuenta que ya no existe no es un vínculo: es un inicio real', async () => {
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: OTHER, sid: 'sid-muerta', authAt: Date.now() - 2 * MINUTE })
    // La primera consulta (¿existe el usuario de la cookie?) da no; las demás sí.
    mocks.usersFindOne.mockResolvedValueOnce(null)

    const token = await mocks.config!.callbacks.jwt({
      token: {},
      user: { id: USER },
      account: { provider: 'github' },
    })

    expect(token).toMatchObject({ id: USER, sid: expect.any(String) })
  })

  it('con las dos cookies de sesiones distintas, en https vincula con el sid de la segura y en http con el de la normal', async () => {
    const authAt = Date.now() - 2 * MINUTE
    const both = `${await cookieFor(SECURE_NAME, { id: USER, sid: 'sid-segura', authAt })}; ${await cookieFor(PLAIN_NAME, { id: USER, sid: 'sid-normal', authAt })}`
    const link = () =>
      mocks.config!.callbacks.jwt({ token: {}, user: { id: USER }, account: { provider: 'github' } })
    mocks.cookieHeader = both

    mocks.requestHeaders = { 'x-forwarded-proto': 'https' }
    expect(await link()).toMatchObject({ sid: 'sid-segura', authAt })
    mocks.requestHeaders = { 'x-forwarded-proto': 'http' }
    expect(await link()).toMatchObject({ sid: 'sid-normal', authAt })
  })

  it('dos sesiones independientes del mismo usuario: vincular en una conserva SU sid, no el de la otra', async () => {
    const authAt = Date.now() - 2 * MINUTE
    mocks.requestHeaders = { 'x-forwarded-proto': 'http' }

    mocks.cookieHeader = await cookieFor(PLAIN_NAME, { id: USER, sid: 'sid-A', authAt })
    const a = await mocks.config!.callbacks.jwt({ token: {}, user: { id: USER }, account: { provider: 'github' } })
    mocks.cookieHeader = await cookieFor(PLAIN_NAME, { id: USER, sid: 'sid-B', authAt })
    const b = await mocks.config!.callbacks.jwt({ token: {}, user: { id: USER }, account: { provider: 'github' } })

    expect(a.sid).toBe('sid-A')
    expect(b.sid).toBe('sid-B')
  })

  it('la cookie con el sid exacto: una cookie sin sid o con sid vacío no se completa con otra lectura', async () => {
    const authAt = Date.now() - 2 * MINUTE
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: USER, authAt })
    mocks.cookie = { id: USER, sid: 'sid-de-auth', authAt } // lo que auth() daría en otra lectura

    const token = await mocks.config!.callbacks.jwt({ token: {}, user: { id: USER }, account: { provider: 'github' } })

    expect(token).toBeNull()
  })
})
