import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  mongooseConnect: vi.fn(),
  clientConnect: vi.fn(),
}))

vi.mock('mongoose', () => ({ default: { connect: mocks.mongooseConnect } }))
vi.mock('mongodb', () => ({
  MongoClient: class {
    connect = mocks.clientConnect
    db() {
      return {}
    }
  },
}))
vi.mock('./indexes', () => ({ ensureUserEmailIndex: vi.fn(async () => ({ ok: true })) }))

async function loadClient() {
  vi.resetModules()
  return import('./client')
}

describe('lib/mongodb/client: reintento tras un rechazo', () => {
  beforeEach(() => {
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/placeholder'
    globalThis.__mongoose = undefined
    globalThis.__mongoClient = undefined
    mocks.mongooseConnect.mockReset()
    mocks.clientConnect.mockReset()
    mocks.clientConnect.mockResolvedValue({ db: () => ({}) })
  })

  afterEach(() => {
    globalThis.__mongoose = undefined
    globalThis.__mongoClient = undefined
  })

  it('connectDB vuelve a conectar tras una primera conexion rechazada', async () => {
    const connection = { connected: true }
    mocks.mongooseConnect.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(connection)
    const { connectDB } = await loadClient()

    await expect(connectDB()).rejects.toThrow('down')
    await expect(connectDB()).resolves.toBe(connection)
    expect(mocks.mongooseConnect).toHaveBeenCalledTimes(2)
  })

  it('clientPromise vuelve a conectar tras una primera conexion rechazada', async () => {
    mocks.clientConnect.mockReset()
    mocks.clientConnect.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ db: () => ({}) })
    const { clientPromise } = await loadClient()

    // La conexion temprana del modulo consume el primer rechazo.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.clientConnect).toHaveBeenCalledTimes(1)

    await expect(clientPromise).resolves.toBeDefined()
    expect(mocks.clientConnect).toHaveBeenCalledTimes(2)
  })

  it('connectMongoClient reutiliza la conexion viva sin volver a conectar', async () => {
    const { connectMongoClient } = await loadClient()

    const first = await connectMongoClient()
    const second = await connectMongoClient()

    expect(second).toBe(first)
    expect(mocks.clientConnect).toHaveBeenCalledTimes(1)
  })
})
