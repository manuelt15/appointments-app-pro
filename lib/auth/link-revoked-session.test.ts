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
  cookieHeader: '',
  headersThrow: false,
  cookieSet: vi.fn(),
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
// El callback `jwt` lee la cabecera `cookie` CRUDA de la petición. Fuera de una
// petición `headers()` lanza; el mock lo reproduce con `headersThrow`.
vi.mock('next/headers', () => ({
  headers: async () => {
    if (mocks.headersThrow) throw new Error('headers() fuera de un ámbito de petición')
    return new Headers(mocks.cookieHeader ? { cookie: mocks.cookieHeader } : {})
  },
  cookies: async () => ({ set: mocks.cookieSet }),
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
const SECRET = 'secreto-de-prueba'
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
  mocks.cookieHeader = ''
  mocks.cookieSet.mockReset()
  mocks.headersThrow = false
  process.env.AUTH_SECRET = SECRET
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

  it('sesión viva del mismo usuario y entrada reciente: tampoco vincula', async () => {
    mocks.cookie = { id: USER, sid: 'sid-viva', authAt: Date.now() - 2 * MINUTE }

    await expect(adapter.linkAccount(account(USER))).rejects.toThrow('A recent sign-in is required')
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('la marca de alta de un usuario no vale para vincular a otro', async () => {
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-otro', proof: 'p' }, async () => {
      await adapter.createUser({ email: 'nueva@example.com' })

      await expect(adapter.linkAccount(account(USER))).rejects.toThrow()
    })
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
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

  it('alta nueva de una cuenta que ya no existe: no vincula aunque el alta sea de esta petición', async () => {
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-borrada', proof: 'p' }, async () => {
      const created = await adapter.createUser({ email: 'borrada@example.com' })
      mocks.usersFindOne.mockResolvedValue(null)

      await expect(adapter.linkAccount(account(created.id))).rejects.toThrow('A recent sign-in is required')
    })
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })

  it('el permiso de alta inicial caduca: pasados más de 60 s ya no vincula sin sesión', async () => {
    await privacyOAuthAttempt.run({ provider: 'github', state: 'state-tarde', proof: 'p' }, async () => {
      const created = await adapter.createUser({ email: 'tarde@example.com' })
      const later = Date.now() + 61 * 1000
      vi.useFakeTimers()
      vi.setSystemTime(later)
      try {
        await expect(adapter.linkAccount(account(created.id))).rejects.toThrow('A recent sign-in is required')
      } finally {
        vi.useRealTimers()
      }
    })
    expect(mocks.innerLinkAccount).not.toHaveBeenCalled()
  })
})

describe('008: login OAuth con cualquier cookie de sesión presente = sin sesión (fail closed)', () => {
  const oauthLogin = () =>
    mocks.config!.callbacks.jwt({ token: {}, user: { id: USER }, account: { provider: 'github' } })

  it('sin ninguna cookie de sesión: login normal con sid y authAt nuevos', async () => {
    const token = await oauthLogin()

    expect(token).toMatchObject({ id: USER, sid: expect.any(String), authAt: expect.any(Number) })
    expect(mocks.cookieSet).not.toHaveBeenCalled()
  })

  it('con una cookie ajena que no es de sesión: login normal', async () => {
    mocks.cookieHeader = 'theme=dark; authjs.callback-url=%2Fhome; authjs.csrf-token=abc'

    expect(await oauthLogin()).toMatchObject({ id: USER, sid: expect.any(String) })
  })

  it.each([
    ['segura', `${SECURE_NAME}=algo`],
    ['normal', `${PLAIN_NAME}=algo`],
    ['__Host-', '__Host-authjs.session-token=algo'],
    ['fragmentada', `${SECURE_NAME}.0=a; ${SECURE_NAME}.1=b`],
    ['repetida', `${PLAIN_NAME}=uno; ${PLAIN_NAME}=dos`],
    ['ilegible', `${PLAIN_NAME}=%%%basura`],
    ['citado vacío (valor no vacío para Auth.js)', `${PLAIN_NAME}=""`],
    ['espacio Unicode', `${PLAIN_NAME}=\u00a0`],
    ['con sufijo raro', `${PLAIN_NAME}X=algo`],
    ['fragmento no numérico', `${SECURE_NAME}.abc=algo`],
    ['base y fragmentos mezclados', `${PLAIN_NAME}=a; ${PLAIN_NAME}.0=b`],
    ['segura y normal a la vez', `${SECURE_NAME}=a; ${PLAIN_NAME}=b`],
  ])('con la cookie de sesión %s devuelve null', async (_nombre, header) => {
    mocks.cookieHeader = `a=1; ${header}; b=2`

    expect(await oauthLogin()).toBeNull()
  })

  it('con una cookie de sesión VACÍA (lo que deja un borrado) y nada más: login normal', async () => {
    mocks.cookieHeader = `${SECURE_NAME}=; ${PLAIN_NAME}.0=`

    expect(await oauthLogin()).toMatchObject({ id: USER, sid: expect.any(String) })
  })

  it('con una cookie real válida del mismo usuario devuelve null: no conserva sid ni authAt', async () => {
    mocks.cookieHeader = await cookieFor(SECURE_NAME, { id: USER, sid: 'sid-viva', authAt: Date.now() - 2 * MINUTE })

    expect(await oauthLogin()).toBeNull()
  })

  it('con una cookie real REVOCADA devuelve null', async () => {
    mocks.cookieHeader = await cookieFor(PLAIN_NAME, { id: USER, sid: 'sid-revocada', authAt: Date.now() - 2 * MINUTE })
    mocks.revokedFindOne.mockResolvedValue({ _id: 'sid-revocada' })

    expect(await oauthLogin()).toBeNull()
  })

  it('fuera de una petición (headers() lanza) devuelve null: fail closed', async () => {
    mocks.headersThrow = true

    expect(await oauthLogin()).toBeNull()
  })

  it('al devolver null borra TODAS las cookies de sesión de la cabecera (si no, el segundo intento rebotaría)', async () => {
    mocks.cookieHeader = `${SECURE_NAME}.0=a; ${SECURE_NAME}.1=b; ${PLAIN_NAME}=c; __Host-authjs.session-token=d; tema=oscuro`

    await oauthLogin()

    const cleared = mocks.cookieSet.mock.calls.map(([c]) => c)
    expect(cleared.map((c) => c.name).sort()).toEqual(
      ['__Host-authjs.session-token', PLAIN_NAME, `${SECURE_NAME}.0`, `${SECURE_NAME}.1`].sort(),
    )
    for (const c of cleared) {
      expect(c).toMatchObject({ value: '', path: '/', maxAge: 0, httpOnly: true, sameSite: 'lax' })
      expect(c.expires.getTime()).toBe(0)
      expect(c.secure).toBe(c.name.startsWith('__'))
    }
  })

  it('si no puede borrarlas (cookies() de solo lectura) sigue devolviendo null', async () => {
    mocks.cookieHeader = `${PLAIN_NAME}=c`
    mocks.cookieSet.mockImplementation(() => { throw new Error('solo lectura') })

    expect(await oauthLogin()).toBeNull()
  })

  it('un segundo intento tras el borrado (cabecera ya sin cookies de sesión) entra normal: no hay bucle', async () => {
    mocks.cookieHeader = `${PLAIN_NAME}=vieja`
    expect(await oauthLogin()).toBeNull()

    mocks.cookieHeader = 'tema=oscuro' // el navegador aplicó los Set-Cookie de borrado
    expect(await oauthLogin()).toMatchObject({ id: USER, sid: expect.any(String) })
  })

  it('las renovaciones y el resto de llamadas al callback no miran la cabecera', async () => {
    mocks.headersThrow = true
    mocks.cookieHeader = `${PLAIN_NAME}=x`
    const token = { id: USER, sid: 'sid-1', authAt: Date.now() - MINUTE }

    expect(await mocks.config!.callbacks.jwt({ token: { ...token } })).toMatchObject(token)
  })
})
