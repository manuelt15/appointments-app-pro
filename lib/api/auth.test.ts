import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    expect(filter).toEqual({ _id: 'key-1', $or: [{ lastUsedAt: null }, { lastUsedAt: { $lt: expect.any(Date) } }] })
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

  describe('el filtro de la escritura decide quién actualiza lastUsedAt', () => {
    const NOW = new Date('2026-12-24T10:00:00.000Z')
    const CUTOFF = new Date(NOW.getTime() - MINUTE_MS)
    const OLD = new Date(NOW.getTime() - 5 * MINUTE_MS)
    const CONTEXT = { businessId: BUSINESS_ID, authType: 'api_key' }

    type Row = { _id: string; lastUsedAt?: Date | null }
    type Clause = { lastUsedAt: null | { $lt: Date } }
    let row: Row
    let modified: number

    // Aplica el filtro como Mongo (`null` también casa con el campo ausente);
    // cualquier otro campo u operador revienta en vez de pasar en silencio.
    const matches = (filter: { _id: string; $or?: Clause[] }) => {
      const { _id, $or, ...unknown } = filter
      if (Object.keys(unknown).length > 0) throw new Error(`Campo sin simular: ${Object.keys(unknown)}`)
      if (_id !== row._id) return false
      if (!$or) return true
      return $or.some(({ lastUsedAt, ...rest }) => {
        if (Object.keys(rest).length > 0) throw new Error(`Campo sin simular: ${Object.keys(rest)}`)
        if (lastUsedAt === null) return row.lastUsedAt === null || row.lastUsedAt === undefined
        const { $lt, ...operators } = lastUsedAt
        if (Object.keys(operators).length > 0) throw new Error(`Operador sin simular: ${Object.keys(operators)}`)
        return row.lastUsedAt instanceof Date && row.lastUsedAt < $lt
      })
    }

    /** Lo que la petición leyó, que puede haber quedado atrás respecto a la fila. */
    const readsMark = (lastUsedAt?: Date | null) => {
      vi.mocked(ApiKey.findOne).mockImplementation((() =>
        Promise.resolve({ _id: 'key-1', businessId: BUSINESS_ID, lastUsedAt, expiresAt: futureExpiry() })) as never)
    }

    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
      row = { _id: 'key-1' }
      modified = 0
      vi.mocked(ApiKey.updateOne).mockImplementation((async (
        filter: { _id: string; $or?: Clause[] },
        update: { $set: { lastUsedAt: Date } },
      ) => {
        if (!matches(filter)) return { matchedCount: 0, modifiedCount: 0 }
        row.lastUsedAt = update.$set.lastUsedAt
        modified += 1
        return { matchedCount: 1, modifiedCount: 1 }
      }) as never)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('dos escrituras concurrentes con la misma marca anterior: ambas autentican y solo una modifica', async () => {
      row.lastUsedAt = OLD
      readsMark(OLD)

      const contexts = await Promise.all([resolveAuth(request('POST')), resolveAuth(request('POST'))])

      expect(contexts).toEqual([CONTEXT, CONTEXT])
      expect(modified).toBe(1)
      expect(row.lastUsedAt).toEqual(NOW)
    })

    it.each<[string, Date | null | undefined]>([
      ['sin campo', undefined],
      ['nulo', null],
      ['anterior al corte', new Date(CUTOFF.getTime() - 1)],
    ])('%s: escribe la hora de la petición', async (_case, mark) => {
      if (mark !== undefined) row.lastUsedAt = mark
      readsMark(mark)

      expect(await resolveAuth(request('POST'))).toEqual(CONTEXT)

      expect(modified).toBe(1)
      expect(row.lastUsedAt).toEqual(NOW)
    })

    it.each<[string, Date]>([
      ['reciente', new Date(NOW.getTime() - 30 * 1000)],
      ['exactamente en el corte', CUTOFF],
    ])('%s: ni lo intenta', async (_case, mark) => {
      row.lastUsedAt = mark
      readsMark(mark)

      expect(await resolveAuth(request('POST'))).toEqual(CONTEXT)

      expect(ApiKey.updateOne).not.toHaveBeenCalled()
    })

    it.each<[string, Date]>([
      ['reciente', new Date(NOW.getTime() - 30 * 1000)],
      ['exactamente en el corte', CUTOFF],
    ])('si otra petición ya dejó la marca %s, no la pisa y autentica igual', async (_case, stored) => {
      row.lastUsedAt = stored
      readsMark(OLD)

      expect(await resolveAuth(request('POST'))).toEqual(CONTEXT)

      expect(modified).toBe(0)
      expect(row.lastUsedAt).toEqual(stored)
    })

    it.each(['GET', 'HEAD', 'OPTIONS'])('%s no intenta escribir', async (method) => {
      readsMark(OLD)

      expect(await resolveAuth(request(method))).toEqual(CONTEXT)

      expect(ApiKey.updateOne).not.toHaveBeenCalled()
    })
  })
})
