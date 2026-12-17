import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import mongoose from 'mongoose'
import { ObjectId, type Db, type MongoClient } from 'mongodb'

// Vinculación de una cuenta OAuth contra Mongo de verdad. La guarda vive en el
// `adapter.linkAccount` que `auth.ts` entrega a NextAuth, así que se ejecuta la
// configuración real (adaptador real, `userStillExists` real contra la base,
// `hasRecentAuthentication` real) y solo se sustituye la sesión actual, que es
// lo que la guarda lee para saber si la entrada es reciente.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27099/appointments_probe \
//     npx vitest run lib/auth/link-account.integration.test.ts
const config = vi.hoisted(() => {
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo.
    const own = new URL(uri)
    own.pathname = `/${baseName}-link`
    process.env.MONGODB_URI = own.toString()
    // Solo para firmar, igual que en el resto de suites de sesión.
    process.env.AUTH_SECRET = 'probe-auth-secret-for-integration-tests'
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

interface CurrentSession {
  user: { id: string; authAt?: number }
}

type LinkAccount = (account: {
  userId: string
  type: string
  provider: string
  providerAccountId: string
}) => Promise<unknown>

interface JwtResult {
  id?: string
  authAt?: number
  provider?: string
}

interface CapturedConfig {
  adapter: { linkAccount: LinkAccount }
  callbacks: {
    jwt: (params: {
      token: Record<string, unknown>
      user?: { id: string }
      account?: { provider: string }
    }) => Promise<JwtResult | null>
  }
}

// La sesión «actual» del navegador: lo que `auth()` devuelve dentro de auth.ts
// mientras se está vinculando la cuenta.
const current = vi.hoisted(() => ({ session: null as CurrentSession | null }))
const captured = vi.hoisted(() => ({ config: null as CapturedConfig | null }))

// NextAuth se sustituye por un doble que guarda la configuración y devuelve la
// sesión de prueba: el resto de la configuración (adaptador, callbacks) es la
// de producción. Sin esto la guarda de `linkAccount` no es alcanzable, porque
// no se exporta.
vi.mock('next-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-auth')>()
  return {
    ...actual,
    default: (input: unknown) => {
      captured.config = input as CapturedConfig
      return {
        handlers: {},
        auth: async () => current.session,
        signIn: async () => undefined,
        signOut: async () => undefined,
      }
    },
  }
})

import { emptyTestDatabase } from '@/lib/mongodb/test-database'

// El callback `jwt` lee la cookie vigente (`next/headers`) para conservar `sid` y
// `authAt` en un vínculo: fuera de una petición no hay cookie, así que se
// sustituye por el token que corresponde a la sesión de prueba.
vi.mock('next/headers', () => ({
  cookies: async () => ({ toString: () => '' }),
  headers: async () => new Headers(),
}))
vi.mock('@/lib/auth/session-cookie', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session-cookie')>()),
  resolveSessionCookie: async () =>
    current.session
      ? {
          isLink: true,
          valid: { sid: 'sid-integracion', authAt: current.session.user.authAt, userId: current.session.user.id },
        }
      : null,
}))

const suite = config.throwaway ? describe : describe.skip

const USER_ID = '65a1b2c3d4e5f6071829ac11'
const MINUTE = 60 * 1000

function oauthAccount(providerAccountId = 'google-ana') {
  return { userId: USER_ID, type: 'oauth', provider: 'google', providerAccountId }
}

suite('vinculación de una cuenta OAuth contra Mongo', () => {
  let client: MongoClient
  let db: Db
  let linkAccount: LinkAccount
  let jwt: CapturedConfig['callbacks']['jwt']

  beforeAll(async () => {
    // Importar auth.ts es lo que construye la configuración y captura el
    // adaptador; necesita MONGODB_URI, que ya está fijado arriba.
    await import('@/auth')
    const { clientPromise } = await import('@/lib/mongodb/client')
    client = await clientPromise
    db = client.db()
    await emptyTestDatabase(db)
    linkAccount = captured.config!.adapter.linkAccount
    jwt = captured.config!.callbacks.jwt
  })

  beforeEach(async () => {
    current.session = null
    await emptyTestDatabase(db)
    await db.collection('users').insertOne({
      _id: new ObjectId(USER_ID),
      name: 'Ana',
      email: 'ana@example.com',
    })
  })

  afterAll(async () => {
    await emptyTestDatabase(db)
    await mongoose.disconnect()
    await client.close()
  })

  it('con una sesión de más de diez minutos rechaza la vinculación y no escribe nada', async () => {
    // Una sesión robada no puede engancharle un proveedor a la cuenta: la
    // vinculación es un cambio de credenciales y exige haber entrado hace poco.
    current.session = { user: { id: USER_ID, authAt: Date.now() - 11 * MINUTE } }

    await expect(linkAccount(oauthAccount())).rejects.toThrow(
      'A recent sign-in is required to link an account',
    )
    expect(await db.collection('accounts').countDocuments({})).toBe(0)
  })

  it('con una sesión reciente acepta la vinculación y conserva el sello de entrada', async () => {
    const authAt = Date.now() - 9 * MINUTE
    current.session = { user: { id: USER_ID, authAt } }

    await expect(linkAccount(oauthAccount())).resolves.toBeTruthy()

    const linked = await db.collection('accounts').findOne({ userId: new ObjectId(USER_ID) })
    expect(linked?.provider).toBe('google')
    expect(linked?.providerAccountId).toBe('google-ana')

    // La vuelta OAuth sobre una cuenta que ya tiene sesión es una vinculación,
    // no una entrada nueva: el sello (`authAt`) del token no se refresca. Si se
    // refrescara, vincular el proveedor alargaría la vida de la sesión y
    // saltaría la guarda de reautenticación del borrado de cuenta.
    const token = await jwt({
      token: {},
      user: { id: USER_ID },
      account: { provider: 'google' },
    })
    expect(token?.id).toBe(USER_ID)
    expect(token?.authAt).toBe(authAt)
    expect((token as { sid?: string } | null)?.sid).toBe('sid-integracion')
  })

  it('sin sesión previa y sin alta nueva en la petición, no vincula (cookie revocada o ausente)', async () => {
    // Un `null` de `auth()` ya no es permiso: la cookie puede ser una revocada y
    // vincular un proveedor a la cuenta sería tomarla. Solo el alta inicial
    // (createUser + linkAccount en la misma petición) enlaza sin sesión, y eso
    // lo cubre lib/auth/link-revoked-session.test.ts.
    expect(current.session).toBeNull()

    await expect(linkAccount(oauthAccount('google-nueva'))).rejects.toThrow(
      'A recent sign-in is required to link an account',
    )
    expect(
      await db.collection('accounts').countDocuments({ providerAccountId: 'google-nueva' }),
    ).toBe(0)
  })
})
