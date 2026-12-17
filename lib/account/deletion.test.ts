import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ObjectId } from 'mongodb'

const mocks = vi.hoisted(() => ({
  usersFind: vi.fn(),
  usersDeleteOne: vi.fn(),
  usersUpdateOne: vi.fn(),
  accountsDeleteMany: vi.fn(),
  sessionsDeleteMany: vi.fn(),
  businessFindOne: vi.fn(),
  businessExists: vi.fn(),
  businessDeleteOne: vi.fn(),
  employeeDeleteMany: vi.fn(),
  employeeDistinct: vi.fn(),
  employeeCountDocuments: vi.fn(),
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
        throw new Error(`Colección inesperada: ${name}`)
      },
    }),
  }),
}))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: { findOne: mocks.businessFindOne, exists: mocks.businessExists, deleteOne: mocks.businessDeleteOne },
}))
vi.mock('@/lib/mongodb/models/Employee', () => ({
  Employee: {
    deleteMany: mocks.employeeDeleteMany,
    distinct: mocks.employeeDistinct,
    countDocuments: mocks.employeeCountDocuments,
  },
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
const CUTOFF = new Date('2026-12-17T11:45:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  delete process.env.ORPHAN_EMPLOYEES_PURGE
  mocks.usersDeleteOne.mockResolvedValue({ deletedCount: 1 })
  mocks.usersUpdateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 })
  mocks.businessExists.mockResolvedValue(null)
  mocks.employeeDistinct.mockResolvedValue([])
  mocks.employeeCountDocuments.mockResolvedValue(0)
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
  it('sin ORPHAN_EMPLOYEES_PURGE solo cuenta lo que borraría, no borra y lo registra en el log', async () => {
    mocks.employeeDistinct.mockResolvedValue([ORPHAN_BUSINESS])
    mocks.businessExists.mockResolvedValue(null)
    mocks.employeeCountDocuments.mockResolvedValue(2)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})

    let run: Awaited<ReturnType<typeof reconcileOrphanEmployees>>
    let logged = ''
    try {
      run = await reconcileOrphanEmployees(NOW)
      logged = info.mock.calls.map((call) => call.join(' ')).join('\n')
    } finally {
      info.mockRestore()
    }

    expect(run).toEqual({ mode: 'simulacion', wouldDelete: 2 })
    expect(mocks.employeeDistinct).toHaveBeenCalledWith('businessId', {
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.businessExists).toHaveBeenCalledWith({ _id: ORPHAN_BUSINESS })
    expect(mocks.employeeCountDocuments).toHaveBeenCalledWith({
      businessId: ORPHAN_BUSINESS,
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(logged).toContain('[orphan-employees] simulacion: 2 fichas huerfanas de mas de 15 minutos')
    expect(logged).toContain('ORPHAN_EMPLOYEES_PURGE=aplicar')
  })

  it("con ORPHAN_EMPLOYEES_PURGE='aplicar' borra como ahora y devuelve el recuento borrado", async () => {
    vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', 'aplicar')
    mocks.employeeDistinct.mockResolvedValue([ORPHAN_BUSINESS])
    mocks.businessExists.mockResolvedValue(null)
    mocks.employeeDeleteMany.mockResolvedValue({ deletedCount: 2 })

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({ mode: 'aplicar', deleted: 2 })
    expect(mocks.employeeDistinct).toHaveBeenCalledWith('businessId', {
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.businessExists).toHaveBeenCalledWith({ _id: ORPHAN_BUSINESS })
    expect(mocks.employeeDeleteMany).toHaveBeenCalledWith({
      businessId: ORPHAN_BUSINESS,
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.employeeCountDocuments).not.toHaveBeenCalled()
  })

  it.each(['true', '1'])("con ORPHAN_EMPLOYEES_PURGE=%s no borra: solo simula", async (value) => {
    vi.stubEnv('ORPHAN_EMPLOYEES_PURGE', value)
    mocks.employeeDistinct.mockResolvedValue([ORPHAN_BUSINESS])
    mocks.businessExists.mockResolvedValue(null)
    mocks.employeeCountDocuments.mockResolvedValue(2)

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({ mode: 'simulacion', wouldDelete: 2 })
    expect(mocks.employeeCountDocuments).toHaveBeenCalledWith({
      businessId: ORPHAN_BUSINESS,
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
  })

  it('no toca una ficha huérfana reciente: el corte de 15 minutos la deja fuera', async () => {
    mocks.employeeDistinct.mockResolvedValue([])

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({ mode: 'simulacion', wouldDelete: 0 })
    expect(mocks.employeeDistinct).toHaveBeenCalledWith('businessId', {
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeCountDocuments).not.toHaveBeenCalled()
  })

  it('no borra empleados de un negocio vivo', async () => {
    mocks.employeeDistinct.mockResolvedValue([LIVE_BUSINESS])
    mocks.businessExists.mockResolvedValue({ _id: new ObjectId(LIVE_BUSINESS) })

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({ mode: 'simulacion', wouldDelete: 0 })
    expect(mocks.businessExists).toHaveBeenCalledWith({ _id: LIVE_BUSINESS })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeCountDocuments).not.toHaveBeenCalled()
  })

  it('un businessId con formato no válido no rompe la pasada y se cuenta como huérfano', async () => {
    mocks.employeeDistinct.mockResolvedValue(['no-es-un-objectid'])
    mocks.employeeCountDocuments.mockResolvedValue(1)

    const run = await reconcileOrphanEmployees(NOW)

    expect(run).toEqual({ mode: 'simulacion', wouldDelete: 1 })
    expect(mocks.businessExists).not.toHaveBeenCalled()
    expect(mocks.employeeCountDocuments).toHaveBeenCalledWith({
      businessId: 'no-es-un-objectid',
      createdAt: { $lt: CUTOFF },
    })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
  })
})
