import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import mongoose from 'mongoose'
import { ObjectId, type Db, type MongoClient } from 'mongodb'

// El endpoint de sesión de verdad: `handlers` de `auth.ts`, la configuración
// completa y Mongo local. Demuestra lo que un mock no demuestra: que devolver
// null desde el callback `jwt` deja `auth()` sin identidad y que Auth.js emite
// la cookie de sesión vacía para borrarla del navegador.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27017/appointments_probe_auth \
//     npx vitest run lib/auth/session.integration.test.ts
const config = vi.hoisted(() => {
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo y
    // más de una borra la suya entera.
    const own = new URL(uri)
    own.pathname = `/${baseName}-auth`
    process.env.MONGODB_URI = own.toString()
    // Solo para firmar la cookie de prueba; no es ningún secreto real.
    process.env.AUTH_SECRET = 'probe-auth-secret-for-integration-tests'
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

const suite = config.throwaway ? describe : describe.skip

// Nombre de la cookie con estrategia JWT sobre http (en producción lleva el
// prefijo __Secure- porque el sitio va por https).
const COOKIE_NAME = 'authjs.session-token'
const USER_ID = '65a1b2c3d4e5f6071829ac01'

type GetHandler = (request: never) => Promise<Response>

let getSession: GetHandler
let client: MongoClient
let db: Db

async function signToken(
  id: string,
  extra: Record<string, unknown> = { sid: 'sid-integracion', authAt: Date.now() - 1000 },
): Promise<string> {
  const { encode } = await import('next-auth/jwt')
  return encode({
    token: { id, name: 'Ana', email: 'ana@example.com', ...extra },
    secret: process.env.AUTH_SECRET!,
    salt: COOKIE_NAME,
  })
}

async function session(cookie: string) {
  const response = await getSession(
    new Request('http://localhost:3000/api/auth/session', {
      headers: { cookie },
    }) as never,
  )
  return { response, body: await response.json() }
}

suite('sesión JWT contra Mongo: la cuenta borrada no conserva la sesión', () => {
  beforeAll(async () => {
    const { handlers } = await import('@/auth')
    getSession = handlers.GET as unknown as GetHandler
    const { connectDB, clientPromise } = await import('@/lib/mongodb/client')
    await connectDB()
    client = await clientPromise
    db = client.db()
    await db.dropDatabase()
  })

  beforeEach(async () => {
    await db.collection('users').deleteMany({})
  })

  afterAll(async () => {
    await db.dropDatabase()
    await mongoose.disconnect()
    await client.close()
  })

  async function seedUser() {
    await db.collection('users').insertOne({
      _id: new ObjectId(USER_ID),
      name: 'Ana',
      email: 'ana@example.com',
      password: 'hash',
    })
  }

  it('solo publica Google y GitHub como proveedores de acceso', async () => {
    const { handlers } = await import('@/auth')
    const response = await handlers.GET(new Request('http://localhost:3000/api/auth/providers') as never)

    expect(response.status).toBe(200)
    expect(Object.keys(await response.json()).sort()).toEqual(['github', 'google'])
  })

  it('un usuario vivo conserva su sesión, con el mismo id de antes', async () => {
    await seedUser()

    const { response, body } = await session(`${COOKIE_NAME}=${await signToken(USER_ID)}`)

    expect(response.status).toBe(200)
    expect(body.user.id).toBe(USER_ID)
  })

  it('el token de un usuario borrado ya no da sesión y la cookie se vacía', async () => {
    await seedUser()
    const cookie = `${COOKIE_NAME}=${await signToken(USER_ID)}`

    // La cuenta desaparece: el token sigue firmado y sin caducar.
    await db.collection('users').deleteOne({ _id: new ObjectId(USER_ID) })

    const { body } = await session(cookie)
    expect(body).toBeNull()

    // Y Auth.js emite la cookie de sesión vacía, caducada, para que el navegador
    // la borre en la siguiente respuesta que la propague.
    const setCookie = (await session(cookie)).response.headers.getSetCookie()
    const clearing = setCookie.find((value) => value.startsWith(`${COOKIE_NAME}=`))
    expect(clearing).toBeDefined()
    expect(clearing).toMatch(new RegExp(`^${COOKIE_NAME}=;`))
    expect(clearing).toMatch(/Max-Age=0/)
  })

  it('un token de un usuario que nunca existió tampoco da sesión', async () => {
    const { body } = await session(`${COOKIE_NAME}=${await signToken(new ObjectId().toHexString())}`)

    expect(body).toBeNull()
  })

  it('una sesión revocada no da sesión y otra del mismo usuario sí', async () => {
    await seedUser()
    await db.collection('revokedsessions').insertOne({
      _id: 'sid-cerrada' as never,
      expiresAt: new Date(Date.now() + 60_000),
    })

    const cerrada = await session(`${COOKIE_NAME}=${await signToken(USER_ID, { sid: 'sid-cerrada', authAt: Date.now() - 1000 })}`)
    const otra = await session(`${COOKIE_NAME}=${await signToken(USER_ID, { sid: 'sid-otra', authAt: Date.now() - 1000 })}`)

    expect(cerrada.body).toBeNull()
    expect(otra.body.user.id).toBe(USER_ID)
  })

  it('un token anterior a la revocación (sin sid) vuelve a pedir inicio de sesión', async () => {
    await seedUser()

    const { body } = await session(`${COOKIE_NAME}=${await signToken(USER_ID, {})}`)

    expect(body).toBeNull()
  })

  it('el primer uso instala el índice TTL de revokedsessions', async () => {
    await seedUser()
    await session(`${COOKIE_NAME}=${await signToken(USER_ID)}`)

    const index = (await db.collection('revokedsessions').indexes()).find((i) => i.name === 'revokedsessions_expiresAt_ttl')
    expect(index?.key).toEqual({ expiresAt: 1 })
    expect(index?.expireAfterSeconds).toBe(0)
  })
})
