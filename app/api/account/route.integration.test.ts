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
  if (uri) {
    // Base de datos propia de esta suite: las de integración corren en paralelo y
    // más de una borra la suya entera.
    const own = new URL(uri)
    own.pathname = `/${baseName}-account`
    process.env.MONGODB_URI = own.toString()
    // Solo para firmar la cookie de prueba; no es ningún secreto real.
    process.env.AUTH_SECRET = 'probe-auth-secret-for-integration-tests'
  }
  return { throwaway: Boolean(uri) && /(probe|test)/i.test(baseName) }
})

const OWNER_ID = '65a1b2c3d4e5f6071829ab01'
const OTHER_ID = '65a1b2c3d4e5f6071829ab02'

// Cookie que lleva la petición que se está probando.
const session = vi.hoisted(() => ({ cookie: '' }))

vi.mock('@/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/auth')>()
  return {
    ...actual,
    // `auth()` tal y como lo ve la ruta: resuelve la cookie contra el endpoint de
    // sesión real de auth.ts. No hay atajo: pasan el callback jwt con su consulta
    // de existencia y el Mongo de prueba, así que un usuario borrado no autentica.
    auth: async () => {
      const response = await actual.handlers.GET(
        new Request('http://localhost:3000/api/auth/session', {
          headers: { cookie: session.cookie },
        }) as never,
      )
      return (await response.json()) ?? null
    },
  }
})

import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { SchedulingLock } from '@/lib/mongodb/models/SchedulingLock'

const suite = config.throwaway ? describe : describe.skip

type DeleteRoute = (request: NextRequest) => Promise<Response>

let removeAccount: DeleteRoute
let readAccount: () => Promise<Response>
let client: MongoClient
let db: Db

interface Seeded {
  mine: { _id: ObjectId; name: string }
  theirs: { _id: ObjectId; name: string }
}

/** Firma una cookie de sesión para esa cuenta, como la que tendría el navegador. */
async function signIn(userId: string, authAgoMs = 0) {
  const { encode } = await import('next-auth/jwt')
  const token = await encode({
    // `authAt` es el sello que pone el callback jwt al entrar: la edad de la
    // sesión se mide desde ahí.
    token: { id: userId, name: 'Ana', email: 'ana@example.com', authAt: Date.now() - authAgoMs },
    secret: process.env.AUTH_SECRET!,
    salt: 'authjs.session-token',
  })
  session.cookie = `authjs.session-token=${token}`
}

async function seed(): Promise<Seeded> {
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

  // Las cuentas guardan su negocio, como hace POST /api/business al crearlo.
  await db.collection('users').insertMany([
    {
      _id: new ObjectId(OWNER_ID),
      name: 'Ana',
      email: 'ana@example.com',
      password: 'hash',
      businessId: mine._id.toString(),
    },
    {
      _id: new ObjectId(OTHER_ID),
      name: 'Luis',
      email: 'luis@example.com',
      businessId: theirs._id.toString(),
    },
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

suite('app/api/account contra Mongo', () => {
  beforeAll(async () => {
    const route = await import('./route')
    removeAccount = route.DELETE
    readAccount = route.GET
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
    session.cookie = ''
    await db.dropDatabase()
  })

  afterAll(async () => {
    await db.dropDatabase()
    await mongoose.disconnect()
    await client.close()
  })

  it('sin sesión responde 401 y no borra nada', async () => {
    await seed()

    const response = await removeAccount(deleteRequest('Bar Pepe'))

    expect(response.status).toBe(401)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(1)
    expect(await Business.countDocuments({ ownerId: OWNER_ID })).toBe(1)
  })

  it('el token de una cuenta borrada ya no autentica: responde 401', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)

    // La cuenta desaparece por fuera mientras el navegador conserva su token
    // firmado y sin caducar.
    await db.collection('users').deleteOne({ _id: new ObjectId(OWNER_ID) })

    const response = await removeAccount(deleteRequest(mine.name))

    expect(response.status).toBe(401)
    // Y no se lleva por delante el negocio: sin cuenta no hay nadie autorizado.
    expect(await Business.findById(mine._id).lean()).not.toBeNull()
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
  })

  it('con el nombre equivocado responde 400 y no borra nada', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)

    const response = await removeAccount(deleteRequest('Floristería Sol'))

    expect(response.status).toBe(400)
    expect(await Business.findById(mine._id).lean()).not.toBeNull()
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
    expect(await Shift.countDocuments({ businessId: mine._id.toString() })).toBe(3)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(1)
  })

  it('con una sesión de más de diez minutos responde 403 reauth y no borra nada', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID, 11 * 60 * 1000)
    const myId = mine._id.toString()

    const response = await removeAccount(deleteRequest(mine.name))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ success: false, details: { reason: 'reauth' } })

    // Nada se ha tocado: ni claves, ni cuenta, ni negocio.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(1)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(1)
    expect(await Business.findById(mine._id).lean()).not.toBeNull()
    expect(await Employee.countDocuments({ businessId: myId })).toBe(2)
    expect(await ApiKey.countDocuments({ businessId: myId })).toBe(1)
  })

  it('con una sesión reciente borra la cuenta entera', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID, 9 * 60 * 1000)

    const response = await removeAccount(deleteRequest(mine.name))

    expect(response.status).toBe(200)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await Business.findById(mine._id).lean()).toBeNull()
  })

  it('borra el negocio entero y deja intacto el otro, con sus conteos', async () => {
    const { mine, theirs } = await seed()
    await signIn(OWNER_ID)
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

  it('sin negocio pero con datos colgando lo deja todo a cero y borra la cuenta', async () => {
    const { mine, theirs } = await seed()
    await signIn(OWNER_ID)
    // El negocio desaparece por fuera, o un intento anterior murió justo aquí:
    // quedan empleados, turnos, candado y clave apuntando a su identificador.
    // La copia en users.businessId es lo único que permite alcanzarlos.
    await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
    expect(await ApiKey.countDocuments({ businessId: mine._id.toString() })).toBe(1)

    const response = await removeAccount(deleteRequest(''))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 2, shifts: 3, apiKeys: 1 },
    })

    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(0)
    expect(await Shift.countDocuments({ businessId: mine._id.toString() })).toBe(0)
    expect(await ApiKey.countDocuments({ businessId: mine._id.toString() })).toBe(0)
    expect(await SchedulingLock.countDocuments({ key: `${mine._id.toString()}:marta` })).toBe(0)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)

    // La otra persona no se toca.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OTHER_ID) })).toBe(1)
    expect(await Employee.countDocuments({ businessId: theirs._id.toString() })).toBe(2)
    expect(await Business.findById(theirs._id).lean()).not.toBeNull()
  })

  it('borra las claves y los candados antes que la cuenta de acceso', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)
    const myId = mine._id.toString()

    // Se mira la base justo cuando cae cada vía de acceso: si la cuenta ya no
    // estuviera, el orden estaría al revés y una muerte a mitad dejaría una
    // clave viva apuntando a un negocio sin dueño.
    const usersLeft: number[] = []
    const originalKeys = ApiKey.deleteMany.bind(ApiKey)
    const originalLocks = SchedulingLock.deleteMany.bind(SchedulingLock)
    const keys = vi.spyOn(ApiKey, 'deleteMany').mockImplementation((async (filter: unknown) => {
      usersLeft.push(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) }))
      return originalKeys(filter as never)
    }) as never)
    const locks = vi.spyOn(SchedulingLock, 'deleteMany').mockImplementation((async (filter: unknown) => {
      usersLeft.push(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) }))
      return originalLocks(filter as never)
    }) as never)

    try {
      expect((await removeAccount(deleteRequest(mine.name))).status).toBe(200)
    } finally {
      keys.mockRestore()
      locks.mockRestore()
    }

    expect(usersLeft).toEqual([1, 1, 0, 0])
    expect(await ApiKey.countDocuments({ businessId: myId })).toBe(0)
    expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${myId}:`) })).toBe(0)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
  })

  it('si falla el borrado de las claves no se corta nada: la cuenta sigue viva y el reintento termina', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)

    const failing = vi.spyOn(ApiKey, 'deleteMany').mockRejectedValueOnce(new Error('proceso muerto'))
    await expect(removeAccount(deleteRequest(mine.name))).rejects.toThrow('proceso muerto')
    failing.mockRestore()

    // Nada se ha tocado: la cuenta sigue existiendo, con su sesión, y el
    // negocio y sus claves están como estaban.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(1)
    expect(await Business.findById(mine._id).lean()).not.toBeNull()
    expect(await ApiKey.countDocuments({ businessId: mine._id.toString() })).toBe(1)

    const retry = await removeAccount(deleteRequest(mine.name))
    expect(retry.status).toBe(200)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await ApiKey.countDocuments({ businessId: mine._id.toString() })).toBe(0)
  })

  it('si el proceso muere al limpiar los hijos, no queda una cuenta viva: solo basura sin acceso', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)

    // Fallo inyectado justo después de borrar la cuenta de acceso: lo que queda
    // en la base son hijos sin dueño, y el mismo token ya no puede entrar.
    const { Employee } = await import('@/lib/mongodb/models/Employee')
    const failing = vi.spyOn(Employee, 'deleteMany').mockRejectedValueOnce(new Error('proceso muerto'))
    let failed = false
    try {
      await removeAccount(deleteRequest(mine.name))
    } catch {
      failed = true
    } finally {
      failing.mockRestore()
    }

    expect(failed).toBe(true)
    // La cuenta de acceso ya no está: se borra antes que los hijos.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    // Y el acceso está cortado aunque queden turnos y empleados sin dueño.
    expect(await removeAccount(deleteRequest(mine.name))).toHaveProperty('status', 401)
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBeGreaterThan(0)
  })

  it('repetir la llamada no revive nada: la cuenta ya no existe y responde 401', async () => {
    const { mine, theirs } = await seed()
    await signIn(OWNER_ID)

    const first = await removeAccount(deleteRequest(mine.name))
    const second = await removeAccount(deleteRequest(mine.name))

    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({
      success: true,
      data: { employees: 2, shifts: 3, apiKeys: 1 },
    })

    // La primera llamada dejó la cuenta de acceso sin existencia: el mismo token
    // ya no autentica, así que un reintento no puede rehacer nada ni dejar una
    // cuenta viva a medias.
    expect(second.status).toBe(401)

    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await Business.findById(mine._id).lean()).toBeNull()

    expect(await Business.findById(theirs._id).lean()).not.toBeNull()
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OTHER_ID) })).toBe(1)
  })

  describe('GET /api/account', () => {
    it('con negocio devuelve el nombre y los números, como siempre', async () => {
      const { mine } = await seed()
      await signIn(OWNER_ID)

      const response = await readAccount()

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        success: true,
        data: { name: mine.name, employees: 2, shifts: 3 },
      })
    })

    it('con la cuenta huérfana responde 200 con orphan y los números reales, no 404', async () => {
      const { mine } = await seed()
      await signIn(OWNER_ID)
      // El negocio ya no está y solo queda cerrar la cuenta: el diálogo tiene
      // que poder abrirse, y un 404 lo dejaba en error. Los empleados y turnos
      // siguen colgando de `users.businessId` y el borrado se los lleva, así
      // que el diálogo los cuenta.
      await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })

      const response = await readAccount()

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        success: true,
        data: { orphan: true, name: null, employees: 2, shifts: 3 },
      })
    })

    it('sin sesión responde 401', async () => {
      await seed()

      expect((await readAccount()).status).toBe(401)
    })
  })
})
