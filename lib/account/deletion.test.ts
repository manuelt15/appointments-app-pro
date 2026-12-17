import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ObjectId } from 'mongodb'

const mocks = vi.hoisted(() => ({
  usersFind: vi.fn(),
  usersDeleteOne: vi.fn(),
  accountsDeleteMany: vi.fn(),
  sessionsDeleteMany: vi.fn(),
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
        if (name === 'users') return { find: mocks.usersFind, deleteOne: mocks.usersDeleteOne }
        if (name === 'accounts') return { deleteMany: mocks.accountsDeleteMany }
        if (name === 'sessions') return { deleteMany: mocks.sessionsDeleteMany }
        throw new Error(`Colección inesperada: ${name}`)
      },
    }),
  }),
}))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: { findOne: mocks.businessFindOne, deleteOne: mocks.businessDeleteOne },
}))
vi.mock('@/lib/mongodb/models/Employee', () => ({ Employee: { deleteMany: mocks.employeeDeleteMany } }))
vi.mock('@/lib/mongodb/models/Shift', () => ({ Shift: { deleteMany: mocks.shiftDeleteMany } }))
vi.mock('@/lib/mongodb/models/ApiKey', () => ({ ApiKey: { deleteMany: mocks.apiKeyDeleteMany } }))
vi.mock('@/lib/mongodb/models/SchedulingLock', () => ({
  SchedulingLock: { deleteMany: mocks.lockDeleteMany },
}))

import { finishPendingDeletions } from './deletion'

const OWNER = new ObjectId().toHexString()
const OTHER = new ObjectId().toHexString()
const FOREIGN_BUSINESS = new ObjectId().toHexString()

beforeEach(() => {
  vi.clearAllMocks()
  mocks.usersDeleteOne.mockResolvedValue({ deletedCount: 1 })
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
