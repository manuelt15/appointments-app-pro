import { afterAll, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { ObjectId } from 'mongodb'
import { decode, encode } from 'next-auth/jwt'
import { NextRequest } from 'next/server'

// Sonda de integración con Next y Auth.js REALES (partida de la del CISO,
// ap17-next-wire.test.ts): ejecuta la ruta de Auth.js dentro de
// `AppRouteRouteModule.handle()` de Next, con Mongo local, PKCE y state reales y
// un doble solo del transporte hacia GitHub, y aplica los `Set-Cookie` finales
// (los que ve el navegador, tras el merge de Next) en una jar.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27017/appointments_probe_altac \
//     npx vitest run 'app/api/auth/[...nextauth]/route.integration.test.ts'
const config = vi.hoisted(() => {
  // Next exige su entorno de servidor (AsyncLocalStorage global) ANTES de que se
  // importe cualquier módulo suyo, y los `import` de abajo se evalúan después.
  process.getBuiltinModule('node:module').createRequire(import.meta.url)('next/dist/server/node-environment.js')
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo.
    const own = new URL(uri)
    own.pathname = `/${baseName}-oauth-wire`
    process.env.MONGODB_URI = own.toString()
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName), dbName: `${baseName}-oauth-wire` }
})

const suite = config.throwaway ? describe : describe.skip

const require = createRequire(import.meta.url)
const host = 'https://app.example'
const secret = 'secreto-de-prueba'
const safe = '__Secure-authjs.session-token'
const plain = 'authjs.session-token'
const uid = new ObjectId('65a1b2c3d4e5f6071829ab01')
const testEmail = 'oauth-wire@example.test'

function router(pathname: string, userland: object) {
  const { AppRouteRouteModule } = require('next/dist/server/route-modules/app-route/module.js')
  const { RouteKind } = require('next/dist/server/route-kind.js')
  const app = new AppRouteRouteModule({
    userland: () => userland,
    definition: { kind: RouteKind.APP_ROUTE, page: `${pathname}/route`, pathname, filename: 'route', bundlePath: '' },
    distDir: '.next',
    relativeProjectDir: '',
    resolvedPagePath: pathname,
  })
  return (req: NextRequest): Promise<Response> =>
    app.handle(req, {
      renderOpts: { supportsDynamicResponse: true, experimental: {} },
      sharedContext: { buildId: 'test-only' },
      params: {},
    })
}

// Un navegador: expira la cookie con Max-Age<=0 o Expires en el pasado.
function isDeletion(line: string) {
  const maxAge = /;\s*Max-Age=(-?\d+)/i.exec(line)
  if (maxAge) return Number(maxAge[1]) <= 0
  const expires = /;\s*Expires=([^;]+)/i.exec(line)
  return !!expires && Date.parse(expires[1]) <= Date.now()
}

class Jar {
  entries = new Map<string, { value: string; path: string }>()
  apply(lines: string[]) {
    for (const line of lines) {
      const [pair, ...attrs] = line.split(';')
      const eq = pair.indexOf('=')
      const name = pair.slice(0, eq)
      const path = attrs.find((x) => x.trim().toLowerCase().startsWith('path='))?.trim().slice(5)
      const secure = attrs.some((x) => x.trim().toLowerCase() === 'secure')
      if (!path) throw new Error(`Missing Path: ${name}`)
      if (name.startsWith('__Secure-') || name.startsWith('__Host-')) expect(secure).toBe(true)
      if (name.startsWith('__Host-')) {
        expect(path).toBe('/')
        expect(attrs.some((x) => x.trim().toLowerCase().startsWith('domain='))).toBe(false)
      }
      if (isDeletion(line)) this.entries.delete(name)
      else this.entries.set(name, { value: pair.slice(eq + 1), path })
    }
  }
  header(path: string) {
    return [...this.entries]
      .filter(([, e]) => e.path === '/' || path === e.path || path.startsWith(e.path + '/'))
      .map(([n, e]) => `${n}=${e.value}`)
      .join('; ')
  }
}

let shutdown: (() => Promise<void>) | undefined
afterAll(async () => {
  await shutdown?.()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

suite('OAuth real (Next + Auth.js): rechazo con cookie de sesión presente y reintento', () => {
  it.each(['revocada', 'ilegible', 'solo-prefijo-inactivo'])(
    'el primer intento caduca todas las cookies de sesión y el segundo abre sesión (cookie %s)',
    async (mode) => {
      vi.stubEnv('AUTH_URL', host)
      vi.stubEnv('AUTH_SECRET', secret)
      vi.stubEnv('AUTH_TRUST_HOST', 'true')
      vi.stubEnv('AUTH_GITHUB_ID', 'prueba-id')
      vi.stubEnv('AUTH_GITHUB_SECRET', 'prueba')
      vi.stubGlobal('fetch', async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input)
        if (url.href === 'https://github.com/login/oauth/access_token') {
          return Response.json({ access_token: 'token-de-prueba', token_type: 'bearer' })
        }
        if (url.href === 'https://api.github.com/user') {
          return Response.json({ id: 7001, name: 'Test', email: testEmail })
        }
        throw new Error(`Red bloqueada en la prueba: ${url.hostname}${url.pathname}`)
      })
      const { clientPromise } = await import('@/lib/mongodb/client')
      const client = await clientPromise
      const db = client.db()
      expect(db.databaseName).toBe(config.dbName)
      shutdown = async () => {
        try {
          await db.dropDatabase()
        } finally {
          await client.close()
        }
      }
      await db.collection('users').updateOne({ _id: uid }, { $set: { email: testEmail, name: 'Test', emailVerified: null } }, { upsert: true })
      await db.collection('accounts').updateOne({ provider: 'github', providerAccountId: '7001' }, { $set: { userId: uid, type: 'oauth' } }, { upsert: true })
      await db.collection('revokedsessions').updateOne({ _id: 'sid-revoked' as never }, { $set: { expiresAt: new Date(Date.now() + 60_000) } }, { upsert: true })

      const privacy = router('/api/privacy-consent', await import('@/app/api/privacy-consent/route'))
      const oauth = router('/api/auth/[...nextauth]', await import('@/app/api/auth/[...nextauth]/route'))
      const expired = router('/api/session/expired', await import('@/app/api/session/expired/route'))
      const proxy = (await import('@/proxy')).default as unknown as (req: NextRequest, ev: object) => Promise<Response>
      const consPath = '/api/privacy-consent'
      const cbPath = '/api/auth/callback/github'
      const jar = new Jar()
      const names = [plain, `${plain}.0`, '__Host-authjs.session-token']
      if (mode !== 'solo-prefijo-inactivo') {
        names.push(safe)
        const value =
          mode === 'revocada'
            ? await encode({ token: { sub: String(uid), id: String(uid), authAt: Date.now() - 1000, sid: 'sid-revoked' }, secret, salt: safe })
            : 'ilegible'
        jar.entries.set(safe, { value, path: '/' })
      }
      for (const name of names.filter((n) => n !== safe)) jar.entries.set(name, { value: 'ilegible', path: '/' })

      async function callback() {
        const notice = await privacy(new NextRequest(host + consPath, { headers: { cookie: jar.header(consPath) } }))
        const { ticket, version } = await notice.json()
        jar.apply(notice.headers.getSetCookie())
        const start = await privacy(
          new NextRequest(host + consPath, {
            method: 'POST',
            headers: { origin: host, cookie: jar.header(consPath), 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'github', accepted: true, version, ticket, callbackUrl: '/home' }),
          }),
        )
        expect(start.status).toBe(200)
        const { url } = await start.json()
        jar.apply(start.headers.getSetCookie())
        const state = new URL(url).searchParams.get('state')
        expect(state).toBeTruthy()
        const redirect = new URL(host + cbPath)
        redirect.search = new URLSearchParams({ code: 'codigo-de-prueba', state: state! }).toString()
        const req = new NextRequest(redirect, { headers: { cookie: jar.header(cbPath) } })
        const mid = await proxy(req, {})
        const result = await oauth(req)
        return { result, middlewareCookies: mid.headers.getSetCookie() as string[] }
      }

      // Primer intento: hay cookies de sesión → vuelve a /login sin abrir sesión ni
      // escribir nada, y las caduca todas.
      const counts = async () => ({
        accounts: await db.collection('accounts').countDocuments({}),
        users: await db.collection('users').countDocuments({}),
      })
      const before = await counts()
      const first = await callback()
      expect(await counts()).toEqual(before)
      const lines = first.result.headers.getSetCookie()
      expect(first.result.status).toBe(302)
      expect(first.result.headers.get('location')).toBe(`${host}/login`)
      for (const name of names) {
        const matching = lines.filter((x) => x.startsWith(`${name}=`))
        expect(matching, `una sola línea Set-Cookie para ${name}`).toHaveLength(1)
        expect(isDeletion(matching[0]), `caducidad efectiva de ${name}: ${matching[0]}`).toBe(true)
      }
      jar.apply([...first.middlewareCookies, ...lines])
      expect([...jar.entries.keys()].filter((x) => x.includes('session-token'))).toEqual([])

      // Sin sesión: /home manda a /login y /login no rebota.
      const home = await proxy(new NextRequest(`${host}/home`, { headers: { cookie: jar.header('/home') } }), {})
      expect(home.headers.get('location')).toBe(`${host}/login`)
      const login = await proxy(new NextRequest(`${host}/login`, { headers: { cookie: jar.header('/login') } }), {})
      expect(login.headers.get('location')).toBeNull()

      // Segundo intento: ya sin cookies de sesión, abre sesión con sid nuevo.
      const second = await callback()
      expect(second.result.status).toBe(302)
      jar.apply([...second.middlewareCookies, ...second.result.headers.getSetCookie()])
      expect(Boolean(jar.entries.get(safe)?.value), 'el segundo OAuth abre sesión').toBe(true)
      const token = await decode({ token: decodeURIComponent(jar.entries.get(safe)!.value), secret, salt: safe })
      expect(token).toMatchObject({ id: String(uid), sid: expect.any(String) })
      expect(token?.sid).not.toBe('sid-revoked')
      const liveHome = await proxy(new NextRequest(`${host}/home`, { headers: { cookie: jar.header('/home') } }), {})
      expect(liveHome.headers.get('location')).toBeNull()
      const liveExpired = await expired(new NextRequest(`${host}/api/session/expired`, { headers: { cookie: jar.header('/api/session/expired') } }))
      expect(liveExpired.headers.get('location')).toBe(`${host}/home`)
      expect(liveExpired.headers.getSetCookie()).toEqual([])
    },
  )
})
