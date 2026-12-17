import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import mongoose from 'mongoose'
import { NextRequest } from 'next/server'
import { encode } from 'next-auth/jwt'
import type { Db, MongoClient } from 'mongodb'

// Logout real contra Mongo: la ruta decodifica cada cookie de sesión de la
// cabecera cruda y escribe una fila por sid en `revokedsessions`.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27017/appointments_probe_altac \
//     npx vitest run app/api/session/logout/route.integration.test.ts
const config = vi.hoisted(() => {
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo.
    const own = new URL(uri)
    own.pathname = `/${baseName}-logout`
    process.env.MONGODB_URI = own.toString()
    // Solo para firmar las cookies de prueba; no es ningún secreto real.
    process.env.AUTH_SECRET = 'secreto-de-prueba'
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

const suite = config.throwaway ? describe : describe.skip

const SECURE_NAME = '__Secure-authjs.session-token'
const PLAIN_NAME = 'authjs.session-token'
const USER = '65a1b2c3d4e5f6071829ac01'
const SECRET = 'secreto-de-prueba'

let post: (request: NextRequest) => Promise<Response>
let client: MongoClient
let db: Db

async function cookie(name: string, sid: string) {
  const value = await encode({
    token: { sub: USER, id: USER, sid, authAt: Date.now() - 60_000 },
    secret: SECRET,
    salt: name,
  })
  return `${name}=${value}`
}

function logout(cookieHeader: string) {
  return post(
    new NextRequest('https://app.example/api/session/logout', {
      method: 'POST',
      headers: { origin: 'https://app.example', cookie: cookieHeader },
    }),
  )
}

suite('POST /api/session/logout contra Mongo', () => {
  beforeAll(async () => {
    post = (await import('./route')).POST as never
    const { connectDB, clientPromise } = await import('@/lib/mongodb/client')
    await connectDB()
    client = await clientPromise
    db = client.db()
    await db.dropDatabase()
  })

  beforeEach(async () => {
    await db.collection('revokedsessions').deleteMany({})
  })

  afterAll(async () => {
    await db.dropDatabase()
    await mongoose.disconnect()
    await client.close()
  })

  it('con la cookie segura y la normal de sesiones distintas revoca las dos', async () => {
    const response = await logout(`${await cookie(SECURE_NAME, 'sid-segura')}; ${await cookie(PLAIN_NAME, 'sid-normal')}`)

    expect(response.status).toBe(200)
    const rows = await db.collection('revokedsessions').find({}).toArray()
    expect(rows.map((r) => r._id as unknown as string).sort()).toEqual(['sid-normal', 'sid-segura'])
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['_id', 'expiresAt'])
      expect(row.expiresAt).toBeInstanceOf(Date)
      expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now())
    }
  })

  it('con un nombre repetido con tokens distintos y con una cookie fragmentada revoca todos', async () => {
    const fragmented = await encode({
      token: { sub: USER, id: USER, sid: 'sid-fragmentada', authAt: Date.now() - 60_000 },
      secret: SECRET,
      salt: SECURE_NAME,
    })
    const half = Math.floor(fragmented.length / 2)
    const header = [
      await cookie(PLAIN_NAME, 'sid-primero'),
      await cookie(PLAIN_NAME, 'sid-segundo'),
      `${SECURE_NAME}.0=${fragmented.slice(0, half)}`,
      `${SECURE_NAME}.1=${fragmented.slice(half)}`,
    ].join('; ')

    expect((await logout(header)).status).toBe(200)

    const ids = (await db.collection('revokedsessions').find({}).toArray()).map((r) => r._id as unknown as string)
    expect(ids.sort()).toEqual(['sid-fragmentada', 'sid-primero', 'sid-segundo'])
  })

  it('revocar dos veces la misma petición es idempotente y no toca otras sesiones', async () => {
    const header = await cookie(PLAIN_NAME, 'sid-este-navegador')

    await logout(header)
    await logout(header)

    const ids = (await db.collection('revokedsessions').find({}).toArray()).map((r) => r._id as unknown as string)
    expect(ids).toEqual(['sid-este-navegador'])
  })

  it('el primer uso instala el índice TTL de revokedsessions', async () => {
    await logout(await cookie(PLAIN_NAME, 'sid-indice'))

    const index = (await db.collection('revokedsessions').indexes()).find((i) => i.name === 'revokedsessions_expiresAt_ttl')
    expect(index?.key).toEqual({ expiresAt: 1 })
    expect(index?.expireAfterSeconds).toBe(0)
  })
})
