import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ObjectId } from 'mongodb'

const mocks = vi.hoisted(() => ({
  usersFind: vi.fn(),
  usersDeleteOne: vi.fn(),
  usersUpdateOne: vi.fn(),
  accountsDeleteMany: vi.fn(),
  sessionsDeleteMany: vi.fn(),
  employeesFind: vi.fn(),
  employeesDeleteMany: vi.fn(),
  shiftsCount: vi.fn(),
  recordsCount: vi.fn(),
  businessesFind: vi.fn(),
  businessFindOne: vi.fn(),
  businessDeleteOne: vi.fn(),
  employeeDeleteMany: vi.fn(),
  shiftDeleteMany: vi.fn(),
  apiKeyDeleteMany: vi.fn(),
  lockDeleteMany: vi.fn(),
}))

vi.mock('@/lib/mongodb/client', () => ({
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) => {
        if (name === 'users') return { find: mocks.usersFind, deleteOne: mocks.usersDeleteOne, updateOne: mocks.usersUpdateOne }
        if (name === 'accounts') return { deleteMany: mocks.accountsDeleteMany }
        if (name === 'sessions') return { deleteMany: mocks.sessionsDeleteMany }
        if (name === 'employees') return { find: mocks.employeesFind, deleteMany: mocks.employeesDeleteMany }
        if (name === 'businesses') return { find: mocks.businessesFind }
        if (name === 'shifts') return { countDocuments: mocks.shiftsCount }
        if (name === 'shiftrecords') return { countDocuments: mocks.recordsCount }
        throw new Error(`Colección inesperada: ${name}`)
      },
    }),
  }),
}))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: { findOne: mocks.businessFindOne, deleteOne: mocks.businessDeleteOne },
}))
vi.mock('@/lib/mongodb/models/Employee', () => ({
  Employee: { deleteMany: mocks.employeeDeleteMany },
}))
vi.mock('@/lib/mongodb/models/Shift', () => ({ Shift: { deleteMany: mocks.shiftDeleteMany } }))
vi.mock('@/lib/mongodb/models/ApiKey', () => ({ ApiKey: { deleteMany: mocks.apiKeyDeleteMany } }))
vi.mock('@/lib/mongodb/models/SchedulingLock', () => ({
  SchedulingLock: { deleteMany: mocks.lockDeleteMany },
}))

import { finishPendingDeletions, markDeletionStarted, reconcileOrphanEmployees } from './deletion'

const OWNER = new ObjectId().toHexString()
const OTHER = new ObjectId().toHexString()
const FOREIGN_BUSINESS = new ObjectId().toHexString()
const ORPHAN_BUSINESS = new ObjectId().toHexString()
const LIVE_BUSINESS = new ObjectId().toHexString()
const NOW = new Date('2026-12-17T12:00:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  delete process.env.ORPHAN_EMPLOYEES_PURGE
  mocks.usersDeleteOne.mockResolvedValue({ deletedCount: 1 })
  mocks.usersUpdateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 })
  mocks.employeesFind.mockReturnValue({ toArray: async () => [] })
  mocks.employeesDeleteMany.mockResolvedValue({ deletedCount: 0 })
  mocks.businessesFind.mockReturnValue({ toArray: async () => [] })
  mocks.accountsDeleteMany.mockResolvedValue({ deletedCount: 1 })
  mocks.sessionsDeleteMany.mockResolvedValue({ deletedCount: 1 })
  for (const remove of [
    mocks.businessDeleteOne,
    mocks.employeeDeleteMany,
    mocks.shiftDeleteMany,
    mocks.apiKeyDeleteMany,
    mocks.lockDeleteMany,
  ]) {
    remove.mockResolvedValue({ deletedCount: 0 })
  }
})

function userRows(rows: Array<Record<string, unknown>>) {
  mocks.usersFind.mockReturnValue({ toArray: async () => rows })
}

describe('finishPendingDeletions', () => {
  it('termina una cuenta marcada sin negocio ni businessId y borra accesos e identidad', async () => {
    userRows([{ _id: new ObjectId(OWNER) }])
    mocks.businessFindOne.mockReturnValue({ select: () => ({ lean: async () => null }) })

    const run = await finishPendingDeletions()

    expect(run.completed).toEqual([OWNER])
    expect(run.pending).toEqual([])
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.sessionsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
  })

  it.each([
    ['ausente', { _id: new ObjectId(OWNER) }],
    ['null', { _id: new ObjectId(OWNER), businessId: null }],
    ['cadena vacía', { _id: new ObjectId(OWNER), businessId: '' }],
  ])('en la pasada trata businessId %s como sin puntero: borra accesos e identidad y no toca datos de negocio', async (_label, row) => {
    userRows([row])
    mocks.businessFindOne.mockReturnValue({ select: () => ({ lean: async () => null }) })

    const run = await finishPendingDeletions()

    expect(run.completed).toEqual([OWNER])
    expect(run.pending).toEqual([])
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.sessionsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
  })

  it('la marca de supresión usa el mismo filtro de sin puntero para ausente, null y cadena vacía', async () => {
    await markDeletionStarted(OWNER, { businessId: null })

    const [filter] = mocks.usersUpdateOne.mock.calls[0]
    expect(filter.businessId).toEqual({ $in: [null, ''] })
  })

  it('una cuenta con businessId que apunta a un negocio ajeno sigue en pending', async () => {
    userRows([{ _id: new ObjectId(OWNER), businessId: FOREIGN_BUSINESS }])
    mocks.businessFindOne.mockImplementation((filter: Record<string, unknown>) => {
      if ('ownerId' in filter) return { select: () => ({ lean: async () => null }) }
      return { lean: async () => ({ ownerId: OTHER }) }
    })

    const run = await finishPendingDeletions()

    expect(run.completed).toEqual([])
    expect(run.pending).toEqual([OWNER])
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
    expect(mocks.accountsDeleteMany).not.toHaveBeenCalled()
    expect(mocks.sessionsDeleteMany).not.toHaveBeenCalled()
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
  })
})

describe('reconcileOrphanEmployees', () => {
  const OLD = new Date('2026-12-17T10:00:00.000Z')

  function oldDoc(fields: Record<string, unknown>) {
    return { createdAt: OLD, ...fields }
  }

  function employeesReturn(rows: Array<Record<string, unknown>>) {
    mocks.employeesFind.mockReturnValue({ toArray: async () => rows })
  }

  function businessesReturn(rows: Array<Record<string, unknown>>) {
    mocks.businessesFind.mockReturnValue({ toArray: async () => rows })
  }

  it('sin ORPHAN_EMPLOYEES_PURGE simula por clase y separa lo que solo se informa', async () => {
    const ids = [
      new ObjectId(),
      new ObjectId(),
      new ObjectId(),
      new ObjectId(),
      new ObjectId(),
      new ObjectId(),
    ]
    employeesReturn([
      oldDoc({ _id: ids[0], businessId: ORPHAN_BUSINESS }),
      oldDoc({ _id: ids[1] }),
      oldDoc({ _id: ids[2], businessId: null }),
      oldDoc({ _id: ids[3], businessId: '' }),
      oldDoc({ _id: ids[4], businessId: 'no-es-un-objectid' }),
      { _id: ids[5], businessId: ORPHAN_BUSINESS },
    ])
    businessesReturn([])
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})

    let run: Awaited<ReturnType<typeof reconcileOrphanEmployees>>
    let logged = ''
    try {
      run = await reconcileOrphanEmployees(NOW)
      logged = info.mock.calls.map((call) => call.join(' ')).join('\n')
    } finally {
      info.mockRestore()
    }

    expect(run).toEqual({
      mode: 'simulacion',
      wouldDelete: 4,
      wouldDeleteByClass: { negocioInexistente: 1, sinPuntero: 3 },
      review: { atypical: 1, missingDate: 1 },
    })
    expect(mocks.employeesFind).toHaveBeenCalledWith({}, expect.anything())
    expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
    expect(logged).toContain('[orphan-employees] simulacion: 4 fichas huerfanas de mas de 15 minutos')
    expect(logged).toContain('negocio inexistente: 1')
    expect(logged).toContain('sin puntero: 3')
    expect(logged).toContain('atipico, revisar a mano: 1')
    expect(logged).toContain('sin fecha: 1')
    expect(logged).toContain('ORPHAN_EMPLOYEES_PURGE=aplicar')
  })

  it("con ORPHAN_EMPLOYEES_PURGE='aplicar' borra exactamente los _id candidatos y no los revisables", async () => {
    vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', 'aplicar')
    const orphanId = new ObjectId()
    const liveId = new ObjectId()
    const atypicalId = new ObjectId()
    const noDateId = new ObjectId()
    employeesReturn([
      oldDoc({ _id: orphanId, businessId: ORPHAN_BUSINESS }),
      oldDoc({ _id: liveId, businessId: LIVE_BUSINESS }),
      oldDoc({ _id: atypicalId, businessId: 'no-es-un-objectid' }),
      { _id: noDateId, businessId: ORPHAN_BUSINESS },
    ])
    businessesReturn([{ _id: new ObjectId(LIVE_BUSINESS) }])
    mocks.employeesDeleteMany.mockResolvedValue({ deletedCount: 1 })

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({
      mode: 'aplicar',
      deleted: 1,
      deletedByClass: { negocioInexistente: 1, sinPuntero: 0 },
      review: { atypical: 1, missingDate: 1 },
    })
    expect(mocks.employeesDeleteMany).toHaveBeenCalledWith({ _id: { $in: [orphanId] } })
  })

  it.each(['true', '1'])("con ORPHAN_EMPLOYEES_PURGE=%s no borra: solo simula", async (value) => {
    vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', value)
    const id = new ObjectId()
    employeesReturn([oldDoc({ _id: id, businessId: ORPHAN_BUSINESS })])
    businessesReturn([])

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({
      mode: 'simulacion',
      wouldDelete: 1,
      wouldDeleteByClass: { negocioInexistente: 1, sinPuntero: 0 },
      review: { atypical: 0, missingDate: 0 },
    })
    expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
  })

  it('un negocio vivo conserva sus fichas con el puntero como ObjectId, cadena o mayúsculas', async () => {
    const live = new ObjectId(LIVE_BUSINESS)
    employeesReturn([
      oldDoc({ _id: new ObjectId(), businessId: live }),
      oldDoc({ _id: new ObjectId(), businessId: LIVE_BUSINESS }),
      oldDoc({ _id: new ObjectId(), businessId: LIVE_BUSINESS.toUpperCase() }),
    ])
    businessesReturn([{ _id: live }])

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({
      mode: 'simulacion',
      wouldDelete: 0,
      wouldDeleteByClass: { negocioInexistente: 0, sinPuntero: 0 },
      review: { atypical: 0, missingDate: 0 },
    })
    expect(mocks.businessesFind).toHaveBeenCalledWith(
      { _id: { $in: expect.arrayContaining([live, LIVE_BUSINESS]) } },
      expect.anything(),
    )
    expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
  })

  it('no toca fichas recientes: solo cuentan las de más de 15 minutos', async () => {
    employeesReturn([
      {
        _id: new ObjectId(),
        businessId: ORPHAN_BUSINESS,
        createdAt: new Date(NOW.getTime() - 5 * 60 * 1000),
      },
    ])

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({
      mode: 'simulacion',
      wouldDelete: 0,
      wouldDeleteByClass: { negocioInexistente: 0, sinPuntero: 0 },
      review: { atypical: 0, missingDate: 0 },
    })
    expect(mocks.employeesFind).toHaveBeenCalledWith({}, expect.anything())
    expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
  })

  it('un businessId de otro tipo BSON o en array se informa como atípico y no es candidato', async () => {
    employeesReturn([
      oldDoc({ _id: new ObjectId(), businessId: 42 }),
      oldDoc({ _id: new ObjectId(), businessId: [LIVE_BUSINESS] }),
    ])

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({
      mode: 'simulacion',
      wouldDelete: 0,
      wouldDeleteByClass: { negocioInexistente: 0, sinPuntero: 0 },
      review: { atypical: 2, missingDate: 0 },
    })
    expect(mocks.businessesFind).not.toHaveBeenCalled()
    expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
  })

  describe('ficha anonimizada huérfana: la referencia vigente manda con puntero y sin él', () => {
    const id = new ObjectId('65a1b2c3d4e5f6071829abcd')
    const HEX = id.toHexString()
    // NOW menos cuatro años: el mismo corte de retención que usa el cron.
    const CUTOFF = new Date('2022-12-17T12:00:00.000Z')

    type Reference = { employeeId: string; endTime?: Date }
    let shiftRows: Reference[]
    let recordRows: Reference[]

    // Aplica el filtro de verdad (`$regex` y `$gte`); otro campo u operador revienta.
    const countIn = (rows: () => Reference[]) => async (filter: Record<string, Record<string, unknown>>) => {
      const { employeeId, endTime, ...unknown } = filter
      if (Object.keys(unknown).length > 0) throw new Error(`Campo sin simular: ${Object.keys(unknown)}`)
      const pattern = new RegExp(employeeId.$regex as string, employeeId.$options as string)
      return rows().filter(
        (row) => pattern.test(row.employeeId) && (!endTime || row.endTime! >= (endTime.$gte as Date)),
      ).length
    }

    beforeEach(() => {
      shiftRows = []
      recordRows = []
      mocks.shiftsCount.mockImplementation(countIn(() => shiftRows))
      mocks.recordsCount.mockImplementation(countIn(() => recordRows))
      mocks.employeesDeleteMany.mockImplementation(async (filter: { _id: { $in: ObjectId[] } }) => ({
        deletedCount: filter._id.$in.length,
      }))
    })

    const pointers: Array<[string, Record<string, unknown>, 'sinPuntero' | 'negocioInexistente']> = [
      ['ausente', {}, 'sinPuntero'],
      ['null', { businessId: null }, 'sinPuntero'],
      ['vacío', { businessId: '' }, 'sinPuntero'],
      ['a un negocio inexistente', { businessId: ORPHAN_BUSINESS }, 'negocioInexistente'],
    ]
    const references: Array<[string, () => void]> = [
      ['un turno vivo', () => shiftRows.push({ employeeId: HEX })],
      ['una copia justo en el corte', () => recordRows.push({ employeeId: HEX, endTime: CUTOFF })],
      ['una copia vigente en mayúsculas', () => recordRows.push({ employeeId: HEX.toUpperCase(), endTime: NOW })],
    ]

    describe.each(pointers)('puntero %s', (_nombre, pointer, clase) => {
      beforeEach(() => employeesReturn([oldDoc({ _id: id, anonymizedAt: OLD, ...pointer })]))

      it.each(references)('con %s ni aplicar la borra ni la simulación la cuenta', async (_caso, seed) => {
        seed()

        expect(await reconcileOrphanEmployees(NOW)).toMatchObject({ wouldDelete: 0, wouldDeleteByClass: { [clase]: 0 } })
        vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', 'aplicar')
        expect(await reconcileOrphanEmployees(NOW)).toMatchObject({ deleted: 0, deletedByClass: { [clase]: 0 } })
        expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
      })

      it('sin referencia vigente (solo una copia vencida) la cuenta y aplicar la borra', async () => {
        recordRows.push({ employeeId: HEX, endTime: new Date(CUTOFF.getTime() - 1) })

        expect(await reconcileOrphanEmployees(NOW)).toMatchObject({ wouldDelete: 1, wouldDeleteByClass: { [clase]: 1 } })
        vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', 'aplicar')
        expect(await reconcileOrphanEmployees(NOW)).toMatchObject({ deleted: 1, deletedByClass: { [clase]: 1 } })
        expect(mocks.employeesDeleteMany).toHaveBeenCalledWith({ _id: { $in: [id] } })
      })

      it('sin anonimizar mantiene la política de huérfanas aunque tenga referencias', async () => {
        employeesReturn([oldDoc({ _id: id, ...pointer })])
        shiftRows.push({ employeeId: HEX })

        expect(await reconcileOrphanEmployees(NOW)).toMatchObject({ wouldDelete: 1, wouldDeleteByClass: { [clase]: 1 } })
      })
    })

    it('con el negocio vivo la conserva como hasta ahora, sin mirar referencias', async () => {
      employeesReturn([oldDoc({ _id: id, anonymizedAt: OLD, businessId: LIVE_BUSINESS })])
      businessesReturn([{ _id: new ObjectId(LIVE_BUSINESS) }])

      expect(await reconcileOrphanEmployees(NOW)).toMatchObject({ wouldDelete: 0 })
      expect(mocks.shiftsCount).not.toHaveBeenCalled()
      expect(mocks.recordsCount).not.toHaveBeenCalled()
    })
  })

  it('ni con aplicar se borran atípicos ni fichas sin fecha', async () => {
    vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', 'aplicar')
    const arrayId = new ObjectId()
    const noDateId = new ObjectId()
    employeesReturn([
      oldDoc({ _id: arrayId, businessId: [LIVE_BUSINESS] }),
      { _id: noDateId, businessId: ORPHAN_BUSINESS },
    ])

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({
      mode: 'aplicar',
      deleted: 0,
      deletedByClass: { negocioInexistente: 0, sinPuntero: 0 },
      review: { atypical: 1, missingDate: 1 },
    })
    expect(mocks.employeesDeleteMany).not.toHaveBeenCalled()
  })
})
