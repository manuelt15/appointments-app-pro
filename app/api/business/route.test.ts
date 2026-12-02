import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { ObjectId } from 'mongodb'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  connectDB: vi.fn(async () => undefined),
  usersUpdateOne: vi.fn(),
  userBusinessId: vi.fn(),
  businessFindOne: vi.fn(),
  businessCountDocuments: vi.fn(),
  businessCreate: vi.fn(),
}))

vi.mock('@/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/mongodb/client', () => ({
  connectDB: mocks.connectDB,
  clientPromise: Promise.resolve({
    db: () => ({ collection: () => ({ updateOne: mocks.usersUpdateOne }) }),
  }),
}))
vi.mock('@/lib/account/user-record', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/account/user-record')>()
  return { ...actual, userBusinessId: mocks.userBusinessId }
})
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: {
    findOne: mocks.businessFindOne,
    countDocuments: mocks.businessCountDocuments,
    create: mocks.businessCreate,
  },
}))

import { POST } from './route'

const OWNER = new ObjectId().toHexString()
const BUSINESS_ID = new ObjectId()

function createRequest(body: unknown = { name: 'Peluqueria Ana', timezone: 'Europe/Madrid' }) {
  return new NextRequest('http://localhost/api/business', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: OWNER } })
  mocks.businessFindOne.mockResolvedValue(null)
  mocks.businessCountDocuments.mockResolvedValue(0)
  mocks.businessCreate.mockResolvedValue({ _id: BUSINESS_ID, ownerId: OWNER, name: 'Peluqueria Ana' })
  mocks.usersUpdateOne.mockResolvedValue({ modifiedCount: 1 })
  mocks.userBusinessId.mockResolvedValue(null)
})

describe('POST /api/business sin sesion', () => {
  it('no crea el negocio de un alta OAuth que aun no acepto el aviso (no tiene sesion)', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await POST(createRequest())

    expect(response.status).toBe(401)
    const body = await response.json()
    expect(body).toEqual({ success: false, error: 'Unauthorized' })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
  })
})

describe('POST /api/business con sesion', () => {
  it('guarda el identificador del negocio en la cuenta de acceso', async () => {
    const response = await POST(createRequest())

    expect(response.status).toBe(201)
    expect(mocks.usersUpdateOne).toHaveBeenCalledTimes(1)
    const [filter, update] = mocks.usersUpdateOne.mock.calls[0]
    expect(filter).toEqual({ _id: new ObjectId(OWNER) })
    expect(update).toEqual({ $set: { businessId: BUSINESS_ID.toString() } })
  })

  it('si el negocio ya existia no vuelve a escribir la cuenta', async () => {
    mocks.businessFindOne.mockResolvedValue({ _id: BUSINESS_ID })

    const response = await POST(createRequest())

    expect(response.status).toBe(409)
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })

  it('una cuenta huerfana no crea otro negocio ni pisa el puntero a sus datos', async () => {
    mocks.userBusinessId.mockResolvedValue(BUSINESS_ID.toString())

    const response = await POST(createRequest())

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      success: false,
      details: { reason: 'orphan-records' },
    })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })

  it('responde 400 a un cuerpo que no es JSON, sin crear ni enlazar nada', async () => {
    const response = await POST(
      new NextRequest('http://localhost/api/business', { method: 'POST', body: '{' }),
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ success: false, error: 'Invalid JSON body' })
    expect(mocks.businessCreate).not.toHaveBeenCalled()
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })
})
