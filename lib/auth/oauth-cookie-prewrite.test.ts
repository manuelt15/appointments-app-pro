import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Regresión de appointments-app-pro-2026-12-24-001: un retorno OAuth con cookie
// de sesión se descarta, pero Auth.js ya había llamado a `createUser` o
// `linkAccount` antes de que el callback `jwt` pudiera negarse. Aquí corren el
// handler de la ruta, `auth.ts` y Auth.js de verdad; solo se simulan el
// proveedor (la red), el almacenamiento y el ámbito de petición de Next.
const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'secreto-de-prueba-del-callback'
  process.env.AUTH_GITHUB_ID = 'github-ficticio'
  process.env.AUTH_GITHUB_SECRET = 'github-ficticio'
  process.env.AUTH_GOOGLE_ID = 'google-ficticio'
  process.env.AUTH_GOOGLE_SECRET = 'google-ficticio'
  delete process.env.AUTH_URL
  delete process.env.NEXTAUTH_URL
  return {
    cookieHeader: '',
    headersThrow: false,
    store: null as unknown,
    createUser: vi.fn(),
    linkAccount: vi.fn(),
    linked: null as null | string,
    revoked: new Set<string>(),
  }
})

const USER = '65a1b2c3d4e5f6071829ab01'
const NEW_USER = '65a1b2c3d4e5f6071829ab02'

vi.mock('@auth/mongodb-adapter', () => {
  const user = (id: string) => ({ id, email: 'ana@example.com', emailVerified: null })
  return {
    MongoDBAdapter: () => ({
      createUser: mocks.createUser,
      linkAccount: mocks.linkAccount,
      getUser: async (id: string) => (id === USER ? user(USER) : null),
      getUserByAccount: async () => (mocks.linked ? user(mocks.linked) : null),
      getUserByEmail: async () => null,
    }),
  }
})

vi.mock('@/lib/mongodb/client', () => {
  const collection = (name: string) => ({
    createIndex: async () => 'indice',
    insertOne: async () => ({}),
    updateOne: async () => ({}),
    findOne: async (filter: { _id?: unknown; providerAccountId?: string }) => {
      if (name === 'revokedsessions') return mocks.revoked.has(String(filter._id)) ? {} : null
      if (name === 'accounts') return mocks.linked ? {} : null
      return filter._id ? { _id: filter._id } : null
    },
  })
  const client = Promise.resolve({ db: () => ({ collection }) })
  return { clientPromise: client, connectMongoClient: client }
})

vi.mock('next/headers', () => ({
  headers: async () => {
    if (mocks.headersThrow) throw new Error('headers() fuera de un ámbito de petición')
    return new Headers({ cookie: mocks.cookieHeader })
  },
  cookies: async () => mocks.store,
}))

import { encode } from 'next-auth/jwt'
import {
  MutableRequestCookiesAdapter,
  appendMutableCookies,
} from 'next/dist/server/web/spec-extension/adapters/request-cookies'
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies'
import { handlers } from '@/auth'
import { GET } from '@/app/api/auth/[...nextauth]/route'
import { PRIVACY_CONSENT_COOKIE } from '@/lib/legal/privacy'
import { PRIVACY_ACCEPT_PATH } from '@/lib/legal/oauth-consent'
import { issuePrivacyConsent, issuePrivacyNoticeTicket } from '@/lib/legal/privacy-consent'

const ORIGIN = 'https://app.example.test'
const SECURE = '__Secure-authjs.session-token'
const PLAIN = 'authjs.session-token'
const HOST = '__Host-authjs.session-token'
const FOREIGN = 'tema=oscuro; otra-sesion=1'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE

type Provider = 'google' | 'github'

const json = (body: unknown) => Response.json(body)
const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

// El proveedor: descubrimiento, intercambio del código y perfil.
vi.stubGlobal('fetch', async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname === '/.well-known/openid-configuration') {
    return json({
      issuer: 'https://accounts.google.com',
      authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      token_endpoint: 'https://oauth2.googleapis.com/token',
      userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
    })
  }
  if (url.host === 'oauth2.googleapis.com') {
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: 'https://accounts.google.com', aud: 'google-ficticio', sub: 'g-1', email: 'ana@example.com', iat: now, exp: now + 300 }
    return json({ access_token: 'a', token_type: 'bearer', id_token: `${base64url({ alg: 'RS256' })}.${base64url(claims)}.firma` })
  }
  if (url.pathname === '/login/oauth/access_token') return json({ access_token: 'a', token_type: 'bearer' })
  if (url.host === 'api.github.com') return json({ id: 1, login: 'ana', email: 'ana@example.com' })
  throw new Error(`Petición no simulada: ${url}`)
})

const pair = (setCookie: string) => setCookie.split(';')[0]

/** El inicio de verdad: csrf y signin, que dejan las cookies de `state` y PKCE. */
async function start(provider: Provider) {
  const csrf = await handlers.GET(new NextRequest(`${ORIGIN}/api/auth/csrf`))
  const { csrfToken } = await csrf.json()
  const response = await handlers.POST(
    new NextRequest(`${ORIGIN}/api/auth/signin/${provider}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: csrf.headers.getSetCookie().map(pair).join('; '),
      },
      body: new URLSearchParams({ csrfToken }).toString(),
    }),
  )
  const state = new URL(response.headers.get('location')!).searchParams.get('state')!
  const oauthCookies = response.headers.getSetCookie().map(pair).filter((c) => /state|pkce/.test(c))
  return { state, oauthCookies: oauthCookies.join('; ') }
}

/** El retorno: handler de la ruta y la fusión de `cookies().set()` que hace Next después. */
async function callback(provider: Provider, sessionCookies: string, { consent = true, badState = false } = {}) {
  const { state, oauthCookies } = await start(provider)
  const proof = issuePrivacyConsent(issuePrivacyNoticeTicket()!, provider, state)!
  const cookie = [oauthCookies, consent ? `${PRIVACY_CONSENT_COOKIE}=${proof}` : '', FOREIGN, sessionCookies]
    .filter(Boolean)
    .join('; ')
  mocks.cookieHeader = cookie
  const store = MutableRequestCookiesAdapter.wrap(new RequestCookies(new Headers({ cookie })))
  const set = vi.spyOn(store, 'set')
  mocks.store = store
  const url = `${ORIGIN}/api/auth/callback/${provider}?code=c&state=${badState ? 'otro' : encodeURIComponent(state)}`
  const response = await GET(new NextRequest(url, { headers: { cookie } }))
  const headers = new Headers(response.headers)
  appendMutableCookies(headers, store)
  return { location: headers.get('location'), setCookies: headers.getSetCookie(), set }
}

const jwe = (name: string, extra: Record<string, unknown> = { sid: 'sid-viva', authAt: Date.now() - 2 * MINUTE }) =>
  encode({ token: { sub: USER, id: USER, ...extra }, secret: process.env.AUTH_SECRET!, salt: name })

const cases: Array<[string, () => Promise<string>]> = [
  ['viva', async () => `${SECURE}=${await jwe(SECURE)}`],
  ['revocada', async () => {
    mocks.revoked.add('sid-revocada')
    return `${SECURE}=${await jwe(SECURE, { sid: 'sid-revocada', authAt: Date.now() - MINUTE })}`
  }],
  ['caducada', async () => `${SECURE}=${await jwe(SECURE, { sid: 'sid-vieja', authAt: Date.now() - 31 * DAY })}`],
  ['sin sid', async () => `${SECURE}=${await jwe(SECURE, { authAt: Date.now() - MINUTE })}`],
  ['ilegible', async () => `${SECURE}=basura`],
  ['fragmentada', async () => {
    const value = await jwe(SECURE)
    return `${SECURE}.0=${value.slice(0, 40)}; ${SECURE}.1=${value.slice(40)}`
  }],
  ['repetida', async () => `${SECURE}=${await jwe(SECURE)}; ${SECURE}=basura`],
  ['de nombre normal', async () => `${PLAIN}=algo`],
  ['con prefijo __Host-', async () => `${HOST}=algo`],
  ['con sufijo', async () => `${SECURE}X=algo`],
  ['con fragmento no numérico', async () => `${SECURE}.abc=algo`],
]

const sessionLines = (setCookies: string[]) => setCookies.filter((c) => c.includes('authjs.session-token'))
const issued = (setCookies: string[]) => sessionLines(setCookies).filter((c) => !/session-token[^=;]*=;/.test(c))

function expectBlocked(result: Awaited<ReturnType<typeof callback>>) {
  expect(mocks.createUser).not.toHaveBeenCalled()
  expect(mocks.linkAccount).not.toHaveBeenCalled()
  expect(issued(result.setCookies)).toEqual([])
  expect(result.location).toBe(`${ORIGIN}/login`)
}

beforeEach(() => {
  mocks.createUser.mockReset().mockImplementation(async (u: object) => ({ ...u, id: NEW_USER }))
  mocks.linkAccount.mockReset().mockImplementation(async (a: object) => a)
  mocks.linked = null
  mocks.headersThrow = false
  mocks.revoked.clear()
})

describe.each(['google', 'github'] as const)('retorno OAuth de %s', (provider) => {
  it.each(cases)('con una cookie de sesión %s no crea, no vincula, no abre sesión y la caduca', async (_name, build) => {
    const cookies = await build()

    const result = await callback(provider, cookies)

    expectBlocked(result)
    const names = [...new Set(cookies.split('; ').map((c) => c.slice(0, c.indexOf('='))))]
    for (const name of names) {
      const line = sessionLines(result.setCookies).find((c) => c.startsWith(`${name}=;`))
      expect(line, name).toMatch(/Expires=Thu, 01 Jan 1970/)
      if (name.startsWith('__')) expect(line, name).toMatch(/; Secure/)
    }
    expect(result.setCookies.filter((c) => /^(tema|otra-sesion)=/.test(c))).toEqual([])
  })

  it('con la cabecera inaccesible falla cerrada: no crea ni vincula', async () => {
    mocks.headersThrow = true

    expectBlocked(await callback(provider, ''))
  })

  it('un callback con state inválido no borra cookies ni escribe', async () => {
    const result = await callback(provider, `${SECURE}=${await jwe(SECURE)}`, { badState: true })

    expect(result.set).not.toHaveBeenCalled()
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.linkAccount).not.toHaveBeenCalled()
  })

  it.each([
    ['sin cookie de sesión', ''],
    ['con las cookies de sesión vacías que deja el borrado', `${SECURE}=; ${PLAIN}.0=`],
  ])('%s entra con su vínculo existente sin escribir nada', async (_name, cookies) => {
    mocks.linked = USER

    const result = await callback(provider, cookies, { consent: false })

    expect(result.location).toBe(ORIGIN)
    expect(issued(result.setCookies)).not.toEqual([])
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.linkAccount).not.toHaveBeenCalled()
  })

  it('sin cookie, sin consentimiento y sin cuenta existente no escribe ni abre sesión: manda a aceptar el aviso', async () => {
    const result = await callback(provider, '', { consent: false })

    expect(result.location).toBe(`${ORIGIN}${PRIVACY_ACCEPT_PATH}`)
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.linkAccount).not.toHaveBeenCalled()
    expect(issued(result.setCookies)).toEqual([])
  })

  it('el alta con consentimiento y sin cookie crea y vincula una sola vez y abre sesión', async () => {
    const result = await callback(provider, '')

    expect(mocks.createUser).toHaveBeenCalledTimes(1)
    expect(mocks.linkAccount).toHaveBeenCalledTimes(1)
    expect(mocks.linkAccount.mock.calls[0][0]).toMatchObject({ userId: NEW_USER, provider })
    expect(issued(result.setCookies)).not.toEqual([])
  })
})
