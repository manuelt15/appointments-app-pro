import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import mongoose from 'mongoose'
import { ObjectId, type Db, type MongoClient } from 'mongodb'

// Alta de negocio contra Mongo de verdad, con dos peticiones a la vez. La
// reserva del identificador vive en una transacción: sin replica set no hay
// transacciones y esta suite no prueba nada, por eso se salta sin base de
// prueba.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27099/appointments_probe \
//     npx vitest run app/api/business/route.integration.test.ts
const config = vi.hoisted(() => {
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo.
    const own = new URL(uri)
    own.pathname = `/${baseName}-business`
    process.env.MONGODB_URI = own.toString()
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

// La sesión que ven las peticiones: el alta exige una cuenta autenticada.
const session = vi.hoisted(() => ({ userId: '' }))

vi.mock('@/auth', () => ({
  auth: async () => (session.userId ? { user: { id: session.userId, name: 'Ana' } } : null),
}))

import { Business } from '@/lib/mongodb/models/Business'
import { emptyTestDatabase } from '@/lib/mongodb/test-database'

const suite = config.throwaway ? describe : describe.skip

type CreateRoute = (request: NextRequest) => Promise<Response>

const OWNER_ID = '65a1b2c3d4e5f6071829ab11'

function createRequest() {
  return new NextRequest('http://localhost/api/business', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Peluquería Ana', timezone: 'Europe/Madrid' }),
  })
}

suite('POST /api/business contra Mongo: dos altas a la vez, una sola ficha', () => {
  let client: MongoClient
  let db: Db
  let createBusiness: CreateRoute

  beforeAll(async () => {
    // La ruta lee MONGODB_URI al importarse; se carga aquí, con el entorno ya
    // fijado, para que `npm test` (sin base de prueba) no reviente al importar.
    ;({ POST: createBusiness } = await import('./route'))
    const { connectDB, clientPromise } = await import('@/lib/mongodb/client')
    await connectDB()
    client = await clientPromise
    db = client.db()
    await emptyTestDatabase(db)
    await Business.init()
  })

  beforeEach(async () => {
    session.userId = ''
    await emptyTestDatabase(db)
  })

  afterAll(async () => {
    await emptyTestDatabase(db)
    await mongoose.disconnect()
    await client.close()
  })

  /** La fila que escribe el adaptador de NextAuth: `_id` ObjectId, sin negocio aún. */
  async function seedAccount() {
    await db.collection('users').insertOne({
      _id: new ObjectId(OWNER_ID),
      name: 'Ana',
      email: 'ana@example.com',
      onboardingWithoutBusiness: true,
    })
  }

  it('dos peticiones simultáneas devuelven la misma ficha y dejan un solo negocio', async () => {
    await seedAccount()
    session.userId = OWNER_ID

    // Las dos leen «esta cuenta no tiene negocio» antes de que ninguna escriba:
    // sin reserva atómica cada una crearía el suyo y la cuenta acabaría con dos.
    const responses = await Promise.all([
      createBusiness(createRequest()),
      createBusiness(createRequest()),
    ])
    const bodies = await Promise.all(responses.map((response) => response.json()))

    // Una crea (201) y la otra encuentra la ficha ya confirmada (200).
    expect(responses.map((response) => response.status).sort()).toEqual([200, 201])

    const ids = bodies.map((body) => String(body.data._id))
    expect(new Set(ids).size).toBe(1)
    expect(ids[0]).toMatch(/^[a-f0-9]{24}$/)

    // Y en la base hay una ficha, no dos.
    expect(await Business.countDocuments({ ownerId: OWNER_ID })).toBe(1)
    expect(await Business.countDocuments({})).toBe(1)

    // La cuenta apunta a esa misma ficha: no queda una copia apuntando a un
    // negocio que se descartó.
    const account = await db.collection('users').findOne({ _id: new ObjectId(OWNER_ID) })
    expect(account?.businessId).toBe(ids[0])
    expect(account?.onboardingWithoutBusiness).toBeUndefined()

    // Las dos respuestas describen el mismo negocio, nombre incluido.
    expect(bodies.map((body) => body.data.name)).toEqual(['Peluquería Ana', 'Peluquería Ana'])
  })
})
