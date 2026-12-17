import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ObjectId, type Db, type MongoClient } from 'mongodb'

// Solo corre contra la base desechable exacta indicada en el encargo. Con
// cualquier otra URI (o sin URI) la suite se salta: nunca toca otra base.
const config = vi.hoisted(() => {
  const target = 'mongodb://127.0.0.1:27017/ap17_huerfanas_prueba'
  const enabled = process.env.MONGODB_TEST_URI === target
  if (enabled) process.env.MONGODB_URI = target
  return { enabled, target }
})

const suite = config.enabled ? describe : describe.skip

suite('reconcileOrphanEmployees contra Mongo real (ap17_huerfanas_prueba)', () => {
  let reconcile: typeof import('./deletion').reconcileOrphanEmployees
  let client: MongoClient
  let db: Db

  beforeAll(async () => {
    const deletion = await import('./deletion')
    reconcile = deletion.reconcileOrphanEmployees
    const { clientPromise } = await import('@/lib/mongodb/client')
    client = await clientPromise
    db = client.db()
    if (db.databaseName !== 'ap17_huerfanas_prueba') {
      throw new Error(`Base inesperada: ${db.databaseName}`)
    }
    await db.dropDatabase()
  })

  afterAll(async () => {
    delete process.env.ORPHAN_EMPLOYEES_PURGE
    if (db) {
      await db.dropDatabase()
      await client.close()
    }
  })

  it('simula por clase sin borrar y aplicar borra exactamente los candidatos de la simulación', async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000)
    const recent = new Date(Date.now() - 5 * 60 * 1000)
    const liveId = new ObjectId()
    const ids = {
      liveObjectId: new ObjectId(),
      liveString: new ObjectId(),
      missingBusiness: new ObjectId(),
      noPointer: new ObjectId(),
      atypical: new ObjectId(),
      recentOrphan: new ObjectId(),
      cisoArrayString: new ObjectId(),
      cisoArrayObjectId: new ObjectId(),
      noDate: new ObjectId(),
    }

    await db.collection('businesses').insertOne({
      _id: liveId,
      ownerId: 'owner-vivo',
      name: 'Negocio vivo',
      slug: 'negocio-vivo',
      timezone: 'Europe/Madrid',
      createdAt: old,
    })
    await db.collection('employees').insertMany([
      {
        _id: ids.liveObjectId,
        businessId: liveId,
        fullName: 'Viva ObjectId',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.liveString,
        businessId: liveId.toHexString(),
        fullName: 'Viva cadena',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.missingBusiness,
        businessId: new ObjectId().toHexString(),
        fullName: 'Negocio inexistente',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.noPointer,
        fullName: 'Sin puntero',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.atypical,
        businessId: 'no-es-un-objectid',
        fullName: 'Atipica',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.recentOrphan,
        businessId: new ObjectId().toHexString(),
        fullName: 'Reciente',
        color: '#6366f1',
        isActive: true,
        createdAt: recent,
      },
      {
        _id: ids.cisoArrayString,
        businessId: [liveId.toHexString()],
        fullName: 'Array cadena negocio vivo',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.cisoArrayObjectId,
        businessId: [liveId],
        fullName: 'Array ObjectId negocio vivo',
        color: '#6366f1',
        isActive: true,
        createdAt: old,
      },
      {
        _id: ids.noDate,
        businessId: new ObjectId().toHexString(),
        fullName: 'Sin fecha',
        color: '#6366f1',
        isActive: true,
      },
    ])

    const visibleLiveBusiness = async () => {
      const rows = await db
        .collection('employees')
        .find(
          { businessId: { $in: [liveId, liveId.toHexString()] }, isActive: true },
          { projection: { _id: 1 } },
        )
        .toArray()
      return rows.map((row) => row._id.toString())
    }

    delete process.env.ORPHAN_EMPLOYEES_PURGE
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    let simulation: Awaited<ReturnType<typeof reconcile>>
    let logged = ''
    try {
      simulation = await reconcile()
      logged = info.mock.calls.map((call) => call.join(' ')).join('\n')
    } finally {
      info.mockRestore()
    }

    expect(simulation).toEqual({
      mode: 'simulacion',
      wouldDelete: 2,
      wouldDeleteByClass: { negocioInexistente: 1, sinPuntero: 1 },
      review: { atypical: 3, missingDate: 1 },
    })
    expect(logged).toContain('[orphan-employees] simulacion: 2 fichas huerfanas de mas de 15 minutos')
    expect(logged).toContain('negocio inexistente: 1')
    expect(logged).toContain('sin puntero: 1')
    expect(logged).toContain('atipico, revisar a mano: 3')
    expect(logged).toContain('sin fecha: 1')
    expect(logged).toContain('ORPHAN_EMPLOYEES_PURGE=aplicar')
    expect(await db.collection('employees').countDocuments()).toBe(9)
    expect(await visibleLiveBusiness()).toEqual(
      expect.arrayContaining([
        ids.liveObjectId.toString(),
        ids.liveString.toString(),
        ids.cisoArrayString.toString(),
        ids.cisoArrayObjectId.toString(),
      ]),
    )

    process.env.ORPHAN_EMPLOYEES_PURGE = 'aplicar'
    try {
      const applied = await reconcile()
      expect(applied).toEqual({
        mode: 'aplicar',
        deleted: 2,
        deletedByClass: { negocioInexistente: 1, sinPuntero: 1 },
        review: { atypical: 3, missingDate: 1 },
      })
    } finally {
      delete process.env.ORPHAN_EMPLOYEES_PURGE
    }

    const remaining = await db.collection('employees').find({}, { projection: { _id: 1 } }).toArray()
    expect(remaining.map((row) => row._id.toString()).sort()).toEqual(
      [
        ids.liveObjectId,
        ids.liveString,
        ids.recentOrphan,
        ids.atypical,
        ids.cisoArrayString,
        ids.cisoArrayObjectId,
        ids.noDate,
      ]
        .map((id) => id.toString())
        .sort(),
    )
    // La consulta escalar por negocio e `isActive` sigue devolviendo las dos
    // fichas con businessId en forma de array (una con cadena y otra con ObjectId).
    expect(await visibleLiveBusiness()).toEqual(
      expect.arrayContaining([
        ids.liveObjectId.toString(),
        ids.liveString.toString(),
        ids.cisoArrayString.toString(),
        ids.cisoArrayObjectId.toString(),
      ]),
    )
  })
})
