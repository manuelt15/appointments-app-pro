import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createHash } from 'node:crypto'
import mongoose from 'mongoose'
import { ObjectId, type MongoClient } from 'mongodb'

// Clave de API contra Mongo de verdad: la única forma de comprobar que una clave
// cuyo negocio ya no existe deja de autenticar.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27017/appointments_probe_apikey \
//     npx vitest run lib/api/auth.integration.test.ts
const config = vi.hoisted(() => {
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo y
    // más de una borra la suya entera.
    const own = new URL(uri)
    own.pathname = `/${baseName}-apikey`
    process.env.MONGODB_URI = own.toString()
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

// El camino de la clave no pasa por la sesión.
vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

import { Business } from '@/lib/mongodb/models/Business'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { emptyTestDatabase } from '@/lib/mongodb/test-database'

type ResolveRoute = (request: NextRequest) => Promise<unknown>

const suite = config.throwaway ? describe : describe.skip

const RAW_KEY = 'sk_probe_clave_de_prueba'

function request() {
  return new NextRequest('http://localhost/api/shifts', {
    method: 'GET',
    headers: { 'x-api-key': RAW_KEY },
  })
}

suite('resolveAuth con API key contra Mongo', () => {
  let client: MongoClient
  let resolveAuthRoute: ResolveRoute

  beforeAll(async () => {
    // Se carga aquí y no arriba: `lib/api/auth` lee MONGODB_URI al importarse y
    // sin base de prueba la suite tiene que saltarse, no reventar.
    resolveAuthRoute = (await import('./auth')).resolveAuth as unknown as ResolveRoute
    const { connectDB, clientPromise } = await import('@/lib/mongodb/client')
    await connectDB()
    client = await clientPromise
    // Sin `dropDatabase()`: en un replica set deja la base en estado
    // «being dropped» unos milisegundos y la creación de colecciones de
    // Mongoose cae dentro. Ver lib/mongodb/test-database.ts.
    await emptyTestDatabase(client.db())
    await Promise.all([Business.init(), ApiKey.init()])
  })

  beforeEach(async () => {
    await emptyTestDatabase(client.db())
  })

  afterAll(async () => {
    await emptyTestDatabase(client.db())
    await mongoose.disconnect()
    await client.close()
  })

  const OWNER_ID = '65a1b2c3d4e5f6071829ab01'

  async function seedBusinessWithKey() {
    const business = await Business.create({
      ownerId: OWNER_ID,
      name: 'Bar Pepe',
      slug: 'bar-pepe',
      timezone: 'Europe/Madrid',
    })
    // La cuenta de acceso del dueño: la escribe el adaptador de NextAuth en
    // `users`, con el mismo id que el negocio guarda como `ownerId`.
    await client.db().collection('users').insertOne({
      _id: new ObjectId(OWNER_ID),
      name: 'Ana',
      email: 'ana@example.com',
    })
    await ApiKey.create({
      businessId: business._id.toString(),
      name: 'Agente de Ana',
      keyHash: createHash('sha256').update(RAW_KEY).digest('hex'),
      // El modelo exige fecha de caducidad y `resolveAuth` rechaza una clave sin
      // ella: una fixture sin `expiresAt` no siembra una clave viva, siembra una
      // que no autentica nunca.
      expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    })
    return business
  }

  it('autentica la clave mientras el negocio y su dueño existan', async () => {
    const business = await seedBusinessWithKey()

    expect(await resolveAuthRoute(request())).toEqual({
      businessId: business._id.toString(),
      authType: 'api_key',
    })
  })

  it('deja de autenticar cuando el dueño ya no existe aunque el negocio siga', async () => {
    // Secuencia del gate: la clave se coló entre el barrido y el borrado de la
    // cuenta, y la limpieza falló. El negocio quedó sin dueño y la clave viva
    // abriría su puerta: ahora deja de valer.
    await seedBusinessWithKey()
    await client.db().collection('users').deleteOne({ _id: new ObjectId(OWNER_ID) })

    expect(await resolveAuthRoute(request())).toBeNull()
  })

  it('deja de autenticar cuando la cuenta está marcada en supresión', async () => {
    // El borrado ya no empieza borrando `users`: marca la cuenta y la limpia
    // después. Para las claves, una cuenta marcada es una cuenta que no está:
    // si no, una clave seguiría abriendo el negocio mientras la supresión se
    // termina (o queda pendiente de revisión).
    await seedBusinessWithKey()
    await client.db().collection('users').updateOne(
      { _id: new ObjectId(OWNER_ID) },
      { $set: { deletionStartedAt: new Date() } },
    )

    expect(await resolveAuthRoute(request())).toBeNull()
  })

  it('deja de autenticar cuando el negocio ya no existe', async () => {
    const business = await seedBusinessWithKey()

    // El negocio desaparece y la clave se queda huérfana: sin esta comprobación
    // seguiría dando acceso a datos que ya no están.
    await Business.deleteOne({ _id: business._id })

    expect(await resolveAuthRoute(request())).toBeNull()
  })

  it('rechaza una clave que no existe, sin tocar nada', async () => {
    await seedBusinessWithKey()

    const other = new NextRequest('http://localhost/api/shifts', {
      method: 'GET',
      headers: { 'x-api-key': 'sk_probe_otra_clave' },
    })

    expect(await resolveAuthRoute(other)).toBeNull()
  })
})
