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
import { emptyTestDatabase } from '@/lib/mongodb/test-database'
import { SHIFT_RECORDS_COLLECTION, type ShiftRecordFields } from '@/lib/legal/shift-records'

const suite = config.throwaway ? describe : describe.skip

type DeleteRoute = (request: NextRequest) => Promise<Response>

let removeAccount: DeleteRoute
let readAccount: () => Promise<Response>
let finishPendingDeletions: () => Promise<{ completed: string[]; pending: string[] }>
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
    // sesión se mide desde ahí. Desde 008 el callback jwt exige además un `sid`
    // sellado al iniciar sesión: sin él la sesión no vale.
    token: { id: userId, name: 'Ana', email: 'ana@example.com', authAt: Date.now() - authAgoMs, sid: `sid-${userId}-${authAgoMs}` },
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
  // Con `expiresAt`: el modelo la exige y sin ella la creación falla, así que
  // la suite no llegaba a probar el borrado.
  await ApiKey.create([
    {
      businessId: mine._id.toString(),
      name: 'Agente de Ana',
      keyHash: 'hash-key-a',
      expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    },
    {
      businessId: theirs._id.toString(),
      name: 'Agente de Luis',
      keyHash: 'hash-key-b',
      expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    },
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
    const deletion = await import('@/lib/account/deletion')
    finishPendingDeletions = deletion.finishPendingDeletions
    const { connectDB, clientPromise } = await import('@/lib/mongodb/client')
    await connectDB()
    client = await clientPromise
    db = client.db()
    // Sin `dropDatabase()`: en un replica set deja la base en estado
    // «being dropped» unos milisegundos y la creación de colecciones de
    // Mongoose cae dentro. Ver lib/mongodb/test-database.ts.
    await emptyTestDatabase(db)
    // Los índices se construyen en segundo plano: esperarlos evita que una
    // creación pendiente resucite una colección después del borrado.
    await Promise.all([Business.init(), Employee.init(), Shift.init(), ApiKey.init()])
  })

  beforeEach(async () => {
    session.cookie = ''
    await emptyTestDatabase(db)
  })

  afterAll(async () => {
    await emptyTestDatabase(db)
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

  it('purga el registro cerrado aunque el turno original ya no exista, sin tocar el de otro negocio', async () => {
    const { mine, theirs } = await seed()
    await signIn(OWNER_ID)
    const records = db.collection<ShiftRecordFields>(SHIFT_RECORDS_COLLECTION)
    const closedRecord = (businessId: string) => ({
      businessId,
      shiftId: new ObjectId().toHexString(),
      employeeId: new ObjectId().toHexString(),
      startTime: new Date('2026-10-01T09:00:00Z'),
      endTime: new Date('2026-10-01T17:00:00Z'),
      closedAt: new Date('2026-10-01T18:00:00Z'),
    })
    const myRecord = closedRecord(mine._id.toString())
    const theirRecord = closedRecord(theirs._id.toString())
    await records.insertMany([myRecord, theirRecord])

    expect((await removeAccount(deleteRequest(mine.name))).status).toBe(200)
    expect(await records.countDocuments({ businessId: myRecord.businessId })).toBe(0)
    expect(await records.findOne({ shiftId: theirRecord.shiftId })).toMatchObject(theirRecord)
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

  it('un businessId que apunta al negocio de otra cuenta no borra nada de ese negocio', async () => {
    // El negocio propio ya no está y `users.businessId` apunta al de otra
    // persona (copia mal escrita o manipulada). Seguir ese identificador sin
    // mirar de quién es el negocio borraría empleados, turnos, claves y
    // candados ajenos: el fallo más caro que puede cometer la limpieza.
    const { mine, theirs } = await seed()
    await signIn(OWNER_ID)
    const theirId = theirs._id.toString()
    await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
    await db.collection('users').updateOne(
      { _id: new ObjectId(OWNER_ID) },
      { $set: { businessId: theirId } },
    )

    let status = 0
    let messages = ''
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const response = await removeAccount(deleteRequest(''))
      status = response.status
      messages = warned.mock.calls.map((call) => String(call[0])).join('\n')
    } finally {
      warned.mockRestore()
    }

    // Ni 200 ni ceros: la cuenta se cierra (marca) y la supresión queda
    // pendiente de revisión, porque no se puede tocar lo que no es suyo.
    expect(status).toBe(409)
    expect(await db.collection('users').findOne({ _id: new ObjectId(OWNER_ID) })).not.toBeNull()

    // Del negocio ajeno no se ha tocado ni una fila.
    expect(await Business.findById(theirs._id).lean()).not.toBeNull()
    expect(await Employee.countDocuments({ businessId: theirId })).toBe(2)
    expect(await Shift.countDocuments({ businessId: theirId })).toBe(1)
    expect(await ApiKey.countDocuments({ businessId: theirId })).toBe(1)
    expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${theirId}:`) })).toBe(1)

    // La cuenta queda marcada: cerrada y sin acceso, pendiente de revisión.
    const row = await db.collection<{ deletionStartedAt?: Date }>('users').findOne({
      _id: new ObjectId(OWNER_ID),
    })
    expect(row?.deletionStartedAt).toBeInstanceOf(Date)

    // El aviso dice de quién es el negocio: la cuenta y el negocio ajeno, y deja
    // la consulta con la que revisar lo que sigue pendiente.
    expect(messages).toContain(OWNER_ID)
    expect(messages).toContain(theirId)
    expect(messages).toContain('db.users.find({ deletionStartedAt: { $exists: true } }')
  })

  it('sin negocio ni businessId termina la supresión: borra accesos e identidad', async () => {
    // Cuenta anterior a `users.businessId`, con el negocio ya fuera y sin
    // puntero que seguir: no hay nada colgando que alcanzar y se cierran
    // accesos e identidad, sin exigir el marcador de alta.
    const { mine } = await seed()
    await signIn(OWNER_ID)
    await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
    await db.collection('users').updateOne(
      { _id: new ObjectId(OWNER_ID) },
      { $unset: { businessId: '' } },
    )

    const response = await removeAccount(deleteRequest(''))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 0 },
    })

    // La identidad y las vías de acceso se han ido: no queda correo ni sesión.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    // Los hijos huérfanos sin puntero no se pueden alcanzar; no se tocan.
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
    expect(await Shift.countDocuments({ businessId: mine._id.toString() })).toBe(3)
  })

  it.each([
    ['null', null],
    ['cadena vacía', ''],
  ])('sin negocio con businessId explícito %s la marca y la ruta lo tratan como sin puntero', async (_label, pointer) => {
    // `$exists:false` no casa con un campo explícitamente `null` ni `''`: la
    // marca tiene que reconocer las tres formas con el mismo filtro.
    const { mine } = await seed()
    await signIn(OWNER_ID)
    await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
    await db.collection('users').updateOne(
      { _id: new ObjectId(OWNER_ID) },
      { $set: { businessId: pointer } },
    )

    const response = await removeAccount(deleteRequest(''))

    expect(response.status).toBe(200)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
  })

  it('la identidad se borra después del segundo barrido: hasta ahí, la marca sigue viva', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)
    const myId = mine._id.toString()

    // En cada barrido se mira el documento del usuario: tiene que seguir ahí,
    // marcado en supresión (el acceso ya está cortado), para poder terminar la
    // limpieza si el proceso muere a mitad. También en el segundo barrido: si
    // la identidad se borrara antes y ese barrido fallara, no quedaría fila
    // marcada que reintentar y la tarea programada no vería nada.
    const usersLeft: number[] = []
    const marked: boolean[] = []
    const originalKeys = ApiKey.deleteMany.bind(ApiKey)
    const originalLocks = SchedulingLock.deleteMany.bind(SchedulingLock)
    const observe = async () => {
      const row = await db.collection<{ _id: ObjectId; deletionStartedAt?: Date }>('users').findOne({
        _id: new ObjectId(OWNER_ID),
      })
      usersLeft.push(row ? 1 : 0)
      marked.push(row?.deletionStartedAt instanceof Date)
    }
    const keys = vi.spyOn(ApiKey, 'deleteMany').mockImplementation((async (filter: unknown) => {
      await observe()
      return originalKeys(filter as never)
    }) as never)
    const locks = vi.spyOn(SchedulingLock, 'deleteMany').mockImplementation((async (filter: unknown) => {
      await observe()
      return originalLocks(filter as never)
    }) as never)

    try {
      expect((await removeAccount(deleteRequest(mine.name))).status).toBe(200)
    } finally {
      keys.mockRestore()
      locks.mockRestore()
    }

    // Los dos barridos ven la fila viva y ya marcada: la identidad se borra
    // después del segundo, así que mientras quede algo por hacer la marca sigue
    // ahí y la limpieza pendiente puede retomarlo.
    expect(usersLeft).toEqual([1, 1, 1, 1])
    expect(marked).toEqual([true, true, true, true])
    expect(await ApiKey.countDocuments({ businessId: myId })).toBe(0)
    expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${myId}:`) })).toBe(0)
    // Y al final sí se va: no queda fila marcada de una cuenta ya limpia.
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
  })

  it('si falla el segundo barrido, la cuenta sigue marcada y la limpieza la cierra en la pasada siguiente', async () => {
    // El segundo barrido es el último paso que puede fallar con la identidad
    // aún viva. Antes iba después de borrar `users`: un fallo aquí dejaba datos
    // colgando sin fila marcada, y nadie los retomaba.
    const { mine } = await seed()
    await signIn(OWNER_ID)

    const originalKeys = ApiKey.deleteMany.bind(ApiKey)
    let sweeps = 0
    const failing = vi.spyOn(ApiKey, 'deleteMany').mockImplementation((async (filter: unknown) => {
      sweeps += 1
      if (sweeps === 2) throw new Error('segundo barrido muerto')
      return originalKeys(filter as never)
    }) as never)

    try {
      await expect(removeAccount(deleteRequest(mine.name))).rejects.toThrow('segundo barrido muerto')
    } finally {
      failing.mockRestore()
    }
    expect(sweeps).toBe(2)

    // La marca sigue en la base: hay algo que reintentar.
    const row = await db.collection<{ deletionStartedAt?: Date }>('users').findOne({
      _id: new ObjectId(OWNER_ID),
    })
    expect(row?.deletionStartedAt).toBeInstanceOf(Date)
    // Y el acceso sigue cortado: el mismo token ya no entra.
    expect((await removeAccount(deleteRequest(mine.name))).status).toBe(401)

    // La tarea programada la cierra en la pasada siguiente.
    const run = await finishPendingDeletions()

    expect(run.completed).toEqual([OWNER_ID])
    expect(run.pending).toEqual([])
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    expect(await Business.findById(mine._id).lean()).toBeNull()
  })

  it('una cuenta marcada en supresión ya no autentica, aunque su identidad siga en la base', async () => {
    // Es el corte de acceso de la marca: la fila existe (la limpieza puede
    // terminarse después), pero el token firmado ya no vale ni entra por aquí.
    const { mine } = await seed()
    await signIn(OWNER_ID)
    await db.collection('users').updateOne(
      { _id: new ObjectId(OWNER_ID) },
      { $set: { deletionStartedAt: new Date() } },
    )

    const response = await removeAccount(deleteRequest('Bar Pepe'))

    expect(response.status).toBe(401)
    expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(1)
    expect(await Business.countDocuments({ ownerId: OWNER_ID })).toBe(1)
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
  })

  it('si falla el barrido de claves, la cuenta ya está marcada y sin acceso: queda pendiente de limpieza', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)

    const failing = vi.spyOn(ApiKey, 'deleteMany').mockRejectedValueOnce(new Error('proceso muerto'))
    await expect(removeAccount(deleteRequest(mine.name))).rejects.toThrow('proceso muerto')
    failing.mockRestore()

    // La marca se escribe antes que nada: la identidad sigue en la base (para
    // poder terminar la limpieza) pero ya no da sesión, ni siquiera un reintento.
    const row = await db.collection<{ deletionStartedAt?: Date }>('users').findOne({
      _id: new ObjectId(OWNER_ID),
    })
    expect(row?.deletionStartedAt).toBeInstanceOf(Date)
    expect((await removeAccount(deleteRequest(mine.name))).status).toBe(401)

    // Y lo que no se llegó a barrer sigue ahí, para que lo recoja la limpieza.
    expect(await Business.findById(mine._id).lean()).not.toBeNull()
    expect(await ApiKey.countDocuments({ businessId: mine._id.toString() })).toBe(1)
  })

  it('si el proceso muere al limpiar los hijos, la cuenta queda marcada, sin acceso y con la identidad viva', async () => {
    const { mine } = await seed()
    await signIn(OWNER_ID)

    // Fallo inyectado justo después de borrar los turnos: lo que queda en la
    // base son empleados y negocio sin identidad borrada, y una marca que corta
    // el acceso sin impedir que la limpieza termine después.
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
    const row = await db.collection<{ deletionStartedAt?: Date }>('users').findOne({
      _id: new ObjectId(OWNER_ID),
    })
    expect(row?.deletionStartedAt).toBeInstanceOf(Date)
    // El acceso está cortado aunque queden empleados: el mismo token da 401.
    expect((await removeAccount(deleteRequest(mine.name))).status).toBe(401)
    expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBeGreaterThan(0)
    // Los turnos ya se habían ido antes del fallo.
    expect(await Shift.countDocuments({ businessId: mine._id.toString() })).toBe(0)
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

  describe('limpieza de supresiones pendientes', () => {
    it('termina la supresión que murió tras borrar los turnos: no queda ni un dato', async () => {
      const { mine, theirs } = await seed()
      await signIn(OWNER_ID)
      const myId = mine._id.toString()

      // El fallo entra justo después de barrer los turnos, con la cuenta ya
      // marcada: es el estado que antes no tenía salida.
      const { Employee } = await import('@/lib/mongodb/models/Employee')
      const failing = vi.spyOn(Employee, 'deleteMany').mockRejectedValueOnce(new Error('proceso muerto'))
      await expect(removeAccount(deleteRequest(mine.name))).rejects.toThrow('proceso muerto')
      failing.mockRestore()

      const run = await finishPendingDeletions()

      expect(run.completed).toEqual([OWNER_ID])
      expect(run.pending).toEqual([])

      expect(await Business.findById(mine._id).lean()).toBeNull()
      expect(await Employee.countDocuments({ businessId: myId })).toBe(0)
      expect(await Shift.countDocuments({ businessId: myId })).toBe(0)
      expect(await ApiKey.countDocuments({ businessId: myId })).toBe(0)
      expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${myId}:`) })).toBe(0)
      expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
      expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
      expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)

      // Y la otra cuenta sigue entera.
      expect(await Business.findById(theirs._id).lean()).not.toBeNull()
      expect(await Employee.countDocuments({ businessId: theirs._id.toString() })).toBe(2)
      expect(await db.collection('users').countDocuments({ _id: new ObjectId(OTHER_ID) })).toBe(1)
    })

    it('no toca un negocio ajeno: la cuenta sigue marcada, se avisa y no se toca nada', async () => {
      // `users.businessId` apunta al negocio de otra persona y el propio ya no
      // está. La limpieza no puede seguir ese identificador a ciegas.
      const { mine, theirs } = await seed()
      const theirId = theirs._id.toString()
      await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
      await db.collection('users').updateOne(
        { _id: new ObjectId(OWNER_ID) },
        { $set: { businessId: theirId, deletionStartedAt: new Date() } },
      )

      let messages = ''
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
      let run: { completed: string[]; pending: string[] }
      try {
        run = await finishPendingDeletions()
        messages = warned.mock.calls.map((call) => String(call[0])).join('\n')
      } finally {
        warned.mockRestore()
      }

      expect(run.completed).toEqual([])
      expect(run.pending).toEqual([OWNER_ID])

      // Nada del negocio ajeno se ha tocado.
      expect(await Business.findById(theirs._id).lean()).not.toBeNull()
      expect(await Employee.countDocuments({ businessId: theirId })).toBe(2)
      expect(await Shift.countDocuments({ businessId: theirId })).toBe(1)
      expect(await ApiKey.countDocuments({ businessId: theirId })).toBe(1)
      expect(await SchedulingLock.countDocuments({ key: new RegExp(`^${theirId}:`) })).toBe(1)

      // La cuenta sigue marcada: cerrada, sin acceso, pendiente de revisión.
      const row = await db.collection<{ deletionStartedAt?: Date }>('users').findOne({
        _id: new ObjectId(OWNER_ID),
      })
      expect(row?.deletionStartedAt).toBeInstanceOf(Date)
      expect(messages).toContain(OWNER_ID)
      expect(messages).toContain(theirId)
    })

    it('es idempotente: la segunda pasada no encuentra nada que cerrar', async () => {
      const { mine } = await seed()
      await signIn(OWNER_ID)

      const { Employee } = await import('@/lib/mongodb/models/Employee')
      const failing = vi.spyOn(Employee, 'deleteMany').mockRejectedValueOnce(new Error('proceso muerto'))
      await expect(removeAccount(deleteRequest(mine.name))).rejects.toThrow('proceso muerto')
      failing.mockRestore()

      const first = await finishPendingDeletions()
      const second = await finishPendingDeletions()

      expect(first.completed).toEqual([OWNER_ID])
      expect(second.completed).toEqual([])
      expect(second.pending).toEqual([])
      expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    })

    it('una cuenta antigua sin businessId ni negocio termina y borra su identidad', async () => {
      // Cuenta anterior a `users.businessId` y con el negocio ya borrado: no hay
      // identificador que seguir, así que se cierran accesos e identidad sin
      // dejarla marcada para siempre.
      const { mine } = await seed()
      await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
      await db.collection('users').updateOne(
        { _id: new ObjectId(OWNER_ID) },
        { $unset: { businessId: '' }, $set: { deletionStartedAt: new Date() } },
      )

      const run = await finishPendingDeletions()

      expect(run.completed).toEqual([OWNER_ID])
      expect(run.pending).toEqual([])
      expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
      expect(await db.collection('accounts').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
      expect(await db.collection('sessions').countDocuments({ userId: new ObjectId(OWNER_ID) })).toBe(0)
      // Los hijos huérfanos sin puntero no se pueden alcanzar.
      expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(2)
    })

    it('termina una cuenta antigua sin businessId cuando el negocio aún existe', async () => {
      // La copia en `users.businessId` falta, pero el negocio se puede resolver
      // por dueño: no hay razón para dejarla pendiente.
      const { mine } = await seed()
      await db.collection('users').updateOne(
        { _id: new ObjectId(OWNER_ID) },
        { $unset: { businessId: '' }, $set: { deletionStartedAt: new Date() } },
      )

      const run = await finishPendingDeletions()

      expect(run.completed).toEqual([OWNER_ID])
      expect(run.pending).toEqual([])
      expect(await Business.findById(mine._id).lean()).toBeNull()
      expect(await Employee.countDocuments({ businessId: mine._id.toString() })).toBe(0)
      expect(await db.collection('users').countDocuments({ _id: new ObjectId(OWNER_ID) })).toBe(0)
    })
  })

  describe('supresión sin negocio', () => {
    it('termina las cuentas marcadas sin negocio y no deja turnos, empleados ni claves', async () => {
      // Dos formas de quedarse sin negocio, las dos ya marcadas (un intento
      // anterior murió a mitad):
      //  - una cuenta de OAuth que nunca llegó a crear negocio;
      //  - una cuenta cuyo negocio se borró antes que ella, con turnos,
      //    empleados, claves y candado colgando de `users.businessId`.
      // La tarea programada tiene que cerrar las dos y no dejar ni una fila.
      const orphanBusinessId = new ObjectId().toHexString()
      const expires = new Date(Date.now() + 60_000)
      await db.collection('users').insertMany([
        {
          _id: new ObjectId(OWNER_ID),
          name: 'Ana',
          email: 'ana@example.com',
          onboardingWithoutBusiness: true,
          deletionStartedAt: new Date(),
        },
        {
          _id: new ObjectId(OTHER_ID),
          name: 'Luis',
          email: 'luis@example.com',
          businessId: orphanBusinessId,
          deletionStartedAt: new Date(),
        },
      ])
      await db.collection('accounts').insertMany([
        { userId: new ObjectId(OWNER_ID), provider: 'google', providerAccountId: 'google-ana' },
        { userId: new ObjectId(OTHER_ID), provider: 'google', providerAccountId: 'google-luis' },
      ])
      await db.collection('sessions').insertMany([
        { userId: new ObjectId(OWNER_ID), sessionToken: 'session-ana', expires },
        { userId: new ObjectId(OTHER_ID), sessionToken: 'session-luis', expires },
      ])
      await Employee.create([
        { businessId: orphanBusinessId, fullName: 'Marta', color: '#6366f1' },
        { businessId: orphanBusinessId, fullName: 'Pablo', color: '#6366f1' },
      ])
      const shift = (day: number) => ({
        businessId: orphanBusinessId,
        employeeId: 'marta',
        startTime: new Date(`2026-10-${String(day).padStart(2, '0')}T09:00:00.000Z`),
        endTime: new Date(`2026-10-${String(day).padStart(2, '0')}T17:00:00.000Z`),
        type: 'shift',
      })
      await Shift.create([shift(1), shift(2), shift(3)])
      await ApiKey.create([
        {
          businessId: orphanBusinessId,
          name: 'Agente de Luis',
          keyHash: 'hash-key-orphan',
          expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        },
      ])
      await SchedulingLock.create([
        { key: `${orphanBusinessId}:marta`, owner: 'owner-luis', expiresAt: expires },
      ])

      const run = await finishPendingDeletions()

      // Las dos se han cerrado; ninguna queda pendiente de revisión.
      expect(run.completed.sort()).toEqual([OWNER_ID, OTHER_ID].sort())
      expect(run.pending).toEqual([])

      // No sobrevive ninguna de las dos identidades ni sus vías de acceso.
      expect(
        await db.collection('users').countDocuments({
          _id: { $in: [new ObjectId(OWNER_ID), new ObjectId(OTHER_ID)] },
        }),
      ).toBe(0)
      expect(await db.collection('accounts').countDocuments({})).toBe(0)
      expect(await db.collection('sessions').countDocuments({})).toBe(0)

      // Y de la cuenta cuyo negocio ya no estaba no queda ni un hijo huérfano:
      // ni turnos, ni empleados, ni claves, ni candados.
      expect(await Employee.countDocuments({ businessId: orphanBusinessId })).toBe(0)
      expect(await Shift.countDocuments({ businessId: orphanBusinessId })).toBe(0)
      expect(await ApiKey.countDocuments({ businessId: orphanBusinessId })).toBe(0)
      expect(
        await SchedulingLock.countDocuments({ key: new RegExp(`^${orphanBusinessId}:`) }),
      ).toBe(0)
    })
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

    it('con un businessId ajeno no devuelve los números del otro negocio', async () => {
      // El negocio propio ya no está y `users.businessId` apunta al de otra
      // persona. El diálogo de borrado no puede enseñar el tamaño del equipo ni
      // la actividad de otra empresa: si el negocio no consta como suyo, ve
      // ceros y ningún nombre, y la respuesta no menciona al negocio ajeno.
      const { mine, theirs } = await seed()
      await signIn(OWNER_ID)
      const theirId = theirs._id.toString()
      await db.collection('businesses').deleteOne({ _id: new ObjectId(mine._id.toHexString()) })
      await db.collection('users').updateOne(
        { _id: new ObjectId(OWNER_ID) },
        { $set: { businessId: theirId } },
      )
      expect(await Employee.countDocuments({ businessId: theirId })).toBe(2)
      expect(await Shift.countDocuments({ businessId: theirId })).toBe(1)

      const response = await readAccount()
      const body = await response.text()

      expect(response.status).toBe(200)
      expect(JSON.parse(body)).toEqual({
        success: true,
        data: { orphan: true, name: null, employees: 0, shifts: 0 },
      })
      expect(body).not.toContain(theirId)
      expect(body).not.toContain(theirs.name)

      // Y el negocio ajeno sigue entero: la lectura no ha tocado nada.
      expect(await Business.findById(theirs._id).lean()).not.toBeNull()
      expect(await Employee.countDocuments({ businessId: theirId })).toBe(2)
      expect(await Shift.countDocuments({ businessId: theirId })).toBe(1)
    })
  })
})
