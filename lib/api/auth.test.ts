import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { ObjectId } from 'mongodb'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { Business } from '@/lib/mongodb/models/Business'
import { resolveAuth } from './auth'

vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/mongodb/models/ApiKey', () => ({
  ApiKey: { findOne: vi.fn(), updateOne: vi.fn() },
}))

vi.mock('@/lib/mongodb/models/Business', () => ({ Business: { findOne: vi.fn() } }))

// La existencia del dueño la resuelve `userStillExists`, la misma consulta que
// revoca la sesión al borrar la cuenta.
vi.mock('@/lib/auth/session-user', () => ({ userStillExists: vi.fn() }))

import { userStillExists } from '@/lib/auth/session-user'

const MINUTE_MS = 60 * 1000

// Una clave real guarda el ObjectId de su negocio como cadena.
const BUSINESS_ID = new ObjectId().toHexString()

const request = (method = 'GET') => new NextRequest('http://localhost/api/shifts', {
  method,
  headers: { 'x-api-key': 'sk_test' },
})

const OWNER_ID = new ObjectId().toHexString()

const storedKey = (lastUsedAt?: Date, expiresAt: Date | null = futureExpiry()) => {
  vi.mocked(ApiKey.findOne).mockResolvedValue({
    _id: 'key-1',
    businessId: BUSINESS_ID,
    lastUsedAt,
    expiresAt: expiresAt ?? undefined,
  } as never)
}

function futureExpiry() {
  return new Date(Date.now() + 24 * 60 * MINUTE_MS)
}

/** El negocio de la clave, con su dueño. `null` = el negocio ya no está. */
const businessOf = (ownerId: string | null = OWNER_ID) => {
  vi.mocked(Business.findOne).mockReturnValue({
    select: () => ({ lean: async () => (ownerId ? { ownerId } : null) }),
  } as never)
}

describe('resolveAuth con API key', () => {
  beforeEach(() => {
    vi.mocked(ApiKey.findOne).mockReset()
    vi.mocked(ApiKey.updateOne).mockReset()
    vi.mocked(Business.findOne).mockReset()
    vi.mocked(userStillExists).mockReset()
    // El negocio de la clave sigue vivo, con su dueño, salvo en los casos que
    // se prueban aparte.
    businessOf()
    vi.mocked(userStillExists).mockResolvedValue(true)
  })

  it('no escribe lastUsedAt en una lectura, aunque la clave lleve una hora sin usarse', async () => {
    storedKey(new Date(Date.now() - 60 * MINUTE_MS))

    const context = await resolveAuth(request('GET'))

    expect(context).toEqual({ businessId: BUSINESS_ID, authType: 'api_key' })
    expect(ApiKey.updateOne).not.toHaveBeenCalled()
  })

  it('escribe lastUsedAt en una escritura si la clave nunca se uso', async () => {
    storedKey(undefined)

    const context = await resolveAuth(request('POST'))

    expect(context).toEqual({ businessId: BUSINESS_ID, authType: 'api_key' })
    expect(ApiKey.updateOne).toHaveBeenCalledTimes(1)
    const [filter, update] = vi.mocked(ApiKey.updateOne).mock.calls[0]
    expect(filter).toEqual({ _id: 'key-1' })
    expect((update as { $set: { lastUsedAt: Date } }).$set.lastUsedAt).toBeInstanceOf(Date)
  })

  it('no repite la escritura dentro del mismo minuto', async () => {
    storedKey(new Date(Date.now() - 30 * 1000))

    await resolveAuth(request('PUT'))

    expect(ApiKey.updateOne).not.toHaveBeenCalled()
  })

  it('vuelve a escribir pasados mas de un minuto desde la ultima escritura', async () => {
    storedKey(new Date(Date.now() - 2 * MINUTE_MS))

    await resolveAuth(request('DELETE'))

    expect(ApiKey.updateOne).toHaveBeenCalledTimes(1)
  })

  it('rechaza una clave caducada sin escribir nada', async () => {
    vi.mocked(ApiKey.findOne).mockResolvedValue({
      _id: 'key-1',
      businessId: BUSINESS_ID,
      lastUsedAt: new Date(Date.now() - 10 * MINUTE_MS),
      expiresAt: new Date(Date.now() - MINUTE_MS),
    } as never)

    const context = await resolveAuth(request('POST'))

    expect(context).toBeNull()
    expect(ApiKey.updateOne).not.toHaveBeenCalled()
  })

  it('rechaza una clave sin fecha de caducidad: no se puede contener si se filtra', async () => {
    storedKey(undefined, null)

    const context = await resolveAuth(request('POST'))

    expect(context).toBeNull()
    expect(ApiKey.updateOne).not.toHaveBeenCalled()
  })

  it('rechaza la clave de un negocio que ya no existe, sin escribir lastUsedAt', async () => {
    // Una clave sobrevive a su negocio cuando el borrado se quedó a medias.
    // Sin esta comprobación seguiría autenticando contra datos que no existen.
    storedKey(undefined)
    businessOf(null)

    const context = await resolveAuth(request('POST'))

    expect(context).toBeNull()
    expect(ApiKey.updateOne).not.toHaveBeenCalled()
  })

  it('rechaza la clave cuyo dueño ya no existe, sin escribir lastUsedAt', async () => {
    // Secuencia del gate: la clave se cuela entre el barrido y el borrado de la
    // cuenta, y la limpieza falla. El negocio sigue ahí pero su dueño no: la
    // clave no puede seguir abriendo la puerta de un negocio sin dueño.
    storedKey(undefined)
    vi.mocked(userStillExists).mockResolvedValue(false)

    const context = await resolveAuth(request('POST'))

    expect(context).toBeNull()
    expect(userStillExists).toHaveBeenCalledWith(OWNER_ID)
    expect(ApiKey.updateOne).not.toHaveBeenCalled()
  })

  it('rechaza una clave cuyo negocio no es un identificador válido', async () => {
    vi.mocked(ApiKey.findOne).mockResolvedValue({
      _id: 'key-1',
      businessId: 'b1',
      lastUsedAt: undefined,
      expiresAt: futureExpiry(),
    } as never)

    expect(await resolveAuth(request('GET'))).toBeNull()
    expect(Business.findOne).not.toHaveBeenCalled()
  })
})
