import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { Types } from 'mongoose'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  usersUpdateOne: vi.fn(),
  usersFindOne: vi.fn(),
  businessFindOne: vi.fn(),
  businessCountDocuments: vi.fn(),
  businessCreate: vi.fn(),
  mongoSession: {},
}))

vi.mock('@/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: async () => {} }))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: {
    db: {
      transaction: (run: (session: object) => unknown) => run(mocks.mongoSession),
      collection: () => ({ updateOne: mocks.usersUpdateOne, findOne: mocks.usersFindOne }),
    },
    findOne: () => ({ session: mocks.businessFindOne }),
    countDocuments: () => ({ session: mocks.businessCountDocuments }),
    create: mocks.businessCreate,
  },
}))

import { POST } from './route'

const OWNER = new Types.ObjectId().toHexString()
const BUSINESS_ID = new Types.ObjectId()

function createRequest() {
  return new NextRequest('http://localhost/api/business', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Peluqueria Ana', timezone: 'Europe/Madrid' }),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: OWNER } })
  mocks.businessFindOne.mockResolvedValue(null)
  mocks.businessCountDocuments.mockResolvedValue(0)
  mocks.businessCreate.mockImplementation(async (rows: object[]) => rows)
  mocks.usersUpdateOne.mockResolvedValue({ matchedCount: 1 })
  mocks.usersFindOne.mockResolvedValue({ _id: new Types.ObjectId(OWNER) })
})

describe('POST /api/business', () => {
  it('no crea un negocio sin sesión', async () => {
    mocks.auth.mockResolvedValue(null)
    const response = await POST(createRequest())
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ success: false, error: 'Unauthorized' })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
  })

  it('reserva el identificador de negocio en la misma transacción que su inserción', async () => {
    const response = await POST(createRequest())
    expect(response.status).toBe(201)
    const { data } = await response.json()
    expect(mocks.usersUpdateOne).toHaveBeenCalledExactlyOnceWith(
      { _id: new Types.ObjectId(OWNER), businessId: { $exists: false }, deletionStartedAt: { $exists: false } },
      { $set: { businessId: data._id }, $unset: { onboardingWithoutBusiness: '' } },
      { session: mocks.mongoSession },
    )
    expect(mocks.businessCreate).toHaveBeenCalledExactlyOnceWith(
      [expect.objectContaining({ _id: new Types.ObjectId(data._id), ownerId: OWNER })],
      { session: mocks.mongoSession },
    )
  })

  it('las repeticiones devuelven el negocio que ya pertenece a la cuenta', async () => {
    mocks.businessFindOne.mockResolvedValue({ _id: BUSINESS_ID, ownerId: OWNER })
    const response = await POST(createRequest())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { ownerId: OWNER } })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })

  it('una cuenta huérfana no crea otro negocio al no poder reservar el identificador', async () => {
    mocks.usersUpdateOne.mockResolvedValue({ matchedCount: 0 })
    const response = await POST(createRequest())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ success: false, details: { reason: 'orphan-records' } })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
  })

  it('responde 400 a un cuerpo que no es JSON, sin crear ni enlazar nada', async () => {
    const response = await POST(new NextRequest('http://localhost/api/business', { method: 'POST', body: '{' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ success: false, error: 'Invalid JSON body' })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })
})
