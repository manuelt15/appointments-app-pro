import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import mongoose from 'mongoose'
import { ObjectId, type Db, type MongoClient } from 'mongodb'

// La ruta lee MONGODB_URI al importarse, así que el entorno se fija antes de
// cualquier import, y el módulo se carga dentro de beforeAll: sin base de prueba
// no se importa nada y la suite se salta entera.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27017/appointments_probe_account \
//     npx vitest run app/api/account/route.integration.test.ts
const config = vi.hoisted(() => {
  const uri = process.env.MONGODB_TEST_URI ?? ''
  const baseName = uri ? new URL(uri).pathname.replace(/^\//, '') : ''
  if (uri) process.env.MONGODB_URI = uri
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

const OWNER_ID = '65a1b2c3d4e5f6071829ab01'
const OTHER_ID = '65a1b2c3d4e5f6071829ab02'

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => ({ user: { id: '65a1b2c3d4e5f6071829ab01' } })),
}))

import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { SchedulingLock } from '@/lib/mongodb/models/SchedulingLock'

const suite = config.throwaway ? describe : describe.skip

type DeleteRoute = (request: NextRequest) => Promise<Response>

let removeAccount: DeleteRoute
let client: MongoClient
let db: Db

interface Seeded {
  mine: { _id: ObjectId; name: string }
  theirs: { _id: ObjectId; name: string }
}

async function seed(): Promise<Seeded> {
  await db.collection('users').insertMany([
    { _id: new ObjectId(OWNER_ID), name: 'Ana', email: 'ana@example.com', password: 'hash' },
    { _id: new ObjectId(OTHER_ID), name: 'Luis', email: 'luis@example.com' },
  ])
  await db.collection('accounts').insertMany([
    { userId: new ObjectId(OWNER_ID), provider: 'google', providerAccountId: 'google-ana' },
    { userId: new ObjectId(OTHER_ID), provider: 'google', providerAccountId: 'google-luis' },
  ])
  const expires = new Date(Date.now() + 60_000)
  await db.collection('sessions').insertMany([
    { userId: new ObjectId(OWNER_ID), sessionToken: 'session-ana', expires },
    { userId: new ObjectId(OTHER_ID), sessionToken: 'session-luis', expires },
  ])

  const mine = await Business.create({
    ownerId: OWNER_ID,
    name: 'Bar Pepe',
    slug: 'bar-pepe',
    timezone: 'Europe/Madrid',
  })
  const theirs = await Business.create({
    ownerId: OTHER_ID,
    name: 'Floristería Sol',
    slug: 'floristeria-sol',
    timezone: 'Europe/Madrid',
  })

  await Employee.create([
    { businessId: mine._id.toString(), fullName: 'Marta', color: '#6366f1' },
    { businessId: mine._id.toString(), fullName: 'Pablo', color: '#6366f1' },
    { businessId: theirs._id.toString(), fullName: 'Elena', color: '#10b981' },
    { businessId: theirs._id.toString(), fullName: 'Jorge', color: '#10b981' },
  ])
  const shift = (businessId: string, employeeId: string, day: number) => ({
    businessId,
    employeeId,
    startTime: new Date(`2026-10-${String(day).padStart(2, '0')}T09:00:00.000Z`),
    endTime: new Date(`2026-10-${String(day).padStart(2, '0')}T17:00:00.000Z`),
    type: 'shift',
  })
  await Shift.create([
    shift(mine._id.toString(), 'marta', 1),
    shift(mine._id.toString(), 'pablo', 2),
    shift(mine._id.toString(), 'marta', 3),
    shift(theirs._id.toString(), 'elena', 4),
  ])
  await ApiKey.create([
    { businessId: mine._id.toString(), name: 'Agente de Ana', keyHash: 'hash-key-a' },
    { businessId: theirs._id.toString(), name: 'Agente de Luis', keyHash: 'hash-key-b' },
  ])
  await SchedulingLock.create([
    { key: `${mine._id.toString()}:marta`, owner: 'owner-a', expiresAt: expires },
    { key: `${theirs._id.toString()}:elena`, owner: 'owner-b', expiresAt: expires },
  ])

  return {
    mine: { _id: mine._id as ObjectId, name: mine.name },
    theirs: { _id: theirs._id as ObjectId, name: theirs.name },
  }
}

function deleteRequest(confirmName: string) {
  return new NextRequest('http://localhost/api/account', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirmName }),
  })
}

suite('DELETE /api/account contra Mongo', () => {
  beforeAll(async () => {
    removeAccount = (await import('./route')).DELETE
    const { connectDB, clientPromise } = await import('@/lib/mongodb/client')
    await connectDB()
    client = await clientPromise
    db = client.db()
    await db.dropDatabase()
    // Los índices se construyen en segundo plano: esperarlos evita que una
    // creación pendiente resucite una colección después del borrado.
    await Promise.all([Business.init(), Employee.init(), Shift.init(), ApiKey.init()])
  })

  beforeEach(async () => {
    await db.dropDatabase()
  })

  afterAll(async () => {
    await db.dropDatabase()
    await mongoose.disconnect()
    await client.close()
  })

  it('con el nombre equivocado responde 400 y no borra nada', async () => {
    const { mine } = await seed()

    const response = await removeAccount(deleteRequest('Floristería Sol'))

    expect(response.status).toBe(400)
    expect(await Business.findById(mine._id).lean()).not.toBeNull()
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
    expect(await Shift.countDocuments({ businessId: mine._id.toString() })).toBe(3)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(1)
  })

  it('borra el negocio entero y deja intacto el otro, con sus conteos', async () => {
    const { mine, theirs } = await seed()
    const myId = mine._id.toString()
    const theirId = theirs._id.toString()

    const response = await removeAccount(deleteRequest(`  ${mine.name}  `))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 2, shifts: 3, apiKeys: 1 },
    })

    // El negocio borrado no deja nada detrás.
    expect(await Business.findById(mine._id).lean()).toBeNull()
    expect(await Employee.countDocuments({ businessId: myId })).toBe(0)
    expect(await Shift.countDocuments({ businessId: myId })).toBe(0)
    expect(await ApiKey.countDocuments({ businessId: myId })).toBe(0)
    expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${myId}:`) })).toBe(0)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)

    // El otro negocio sigue igual: negocio, equipo, turnos, clave, candado y cuenta.
    const survivor = await Business.findById(theirs._id).lean()
    expect(survivor?.name).toBe(theirs.name)
    expect(await Employee.countDocuments({ businessId: theirId })).toBe(2)
    expect(await Shift.countDocuments({ businessId: theirId })).toBe(1)
    expect(await ApiKey.countDocuments({ businessId: theirId })).toBe(1)
    expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${theirId}:`) })).toBe(1)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OTHER_ID) })).toBe(1)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OTHER_ID) })).toBe(1)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OTHER_ID) })).toBe(1)
  })

  it('con el negocio borrado a mano termina de borrar la cuenta huérfana, sin pedir el nombre', async () => {
    const { mine, theirs } = await seed()
    // El negocio desaparece por fuera, o un intento anterior murió justo aquí:
    // quedan la cuenta de acceso y la sesión, y ya no hay nombre que confirmar.
    await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })

    const response = await removeAccount(deleteRequest(''))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 0 },
    })

    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)

    // La otra persona no se toca.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OTHER_ID) })).toBe(1)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OTHER_ID) })).toBe(1)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OTHER_ID) })).toBe(1)
    expect(await Business.findById(theirs._id).lean()).not.toBeNull()
  })

  it('dos llamadas seguidas no revientan y la segunda responde con ceros', async () => {
    const { mine, theirs } = await seed()

    const first = await removeAccount(deleteRequest(mine.name))
    const second = await removeAccount(deleteRequest(mine.name))

    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({
      success: true,
      data: { employees: 2, shifts: 3, apiKeys: 1 },
    })
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 0 },
    })

    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)

    expect(await Business.findById(theirs._id).lean()).not.toBeNull()
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OTHER_ID) })).toBe(1)
  })
})
