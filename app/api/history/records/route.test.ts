import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { connectDB } from '@/lib/mongodb/client'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  records: [] as Record<string, unknown>[],
  timezone: 'Europe/Madrid' as string | undefined,
  collection: vi.fn(),
  findBusiness: vi.fn(),
}))

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Shift', () => ({ Shift: { db: { db: { collection: db.collection } } } }))
vi.mock('@/lib/mongodb/models/Business', () => ({ Business: { findOne: db.findBusiness } }))

import { GET } from './route'

/** Aplica filtro, orden, salto, tope y proyeccion como lo haria la base. */
function matches(row: Row, filter: Row) {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key]
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition as Row).every(([operator, limit]) => {
        const left = (value as Date).getTime()
        const right = (limit as Date).getTime()
        if (operator === '$lt') return left < right
        if (operator === '$gt') return left > right
        if (operator === '$gte') return left >= right
        throw new Error(`operador sin doble: ${operator}`)
      })
    }
    return value === condition
  })
}

function compare(a: unknown, b: unknown) {
  const left = a instanceof Date ? a.getTime() : String(a)
  const right = b instanceof Date ? b.getTime() : String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

const queries: { filter: Row; projection: Row | undefined }[] = []

function recordsCollection() {
  return {
    find(filter: Row, options?: { projection?: Row }) {
      queries.push({ filter, projection: options?.projection })
      let rows = db.records.filter((row) => matches(row, filter))
      const cursor = {
        sort(order: Record<string, 1 | -1>) {
          rows = [...rows].sort((a, b) => {
            for (const [key, direction] of Object.entries(order)) {
              const result = compare(a[key], b[key]) * direction
              if (result !== 0) return result
            }
            return 0
          })
          return cursor
        },
        skip(count: number) { rows = rows.slice(count); return cursor },
        limit(count: number) { rows = rows.slice(0, count); return cursor },
        async toArray() {
          const projection = options?.projection
          if (!projection) return rows
          return rows.map((row) => Object.fromEntries(
            Object.entries(row).filter(([key]) => key === '_id' || projection[key] === 1),
          ))
        },
      }
      return cursor
    },
    async countDocuments(filter: Row) {
      return db.records.filter((row) => matches(row, filter)).length
    },
  }
}

function record(id: string, start: string, end: string, extra: Row = {}): Row {
  return {
    _id: id,
    shiftId: `shift-${id}`,
    businessId: 'b1',
    employeeId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    startTime: new Date(start),
    endTime: new Date(end),
    closedAt: new Date('2026-12-01T00:00:00Z'),
    notes: 'diagnostico privado',
    type: 'sick_leave',
    ...extra,
  }
}

const get = (query: string) => GET(new NextRequest(`http://localhost/api/history/records${query}`))
const ids = async (query: string) => (await (await get(query)).json()).data.map((row: Row) => row.id)
const session = () => vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'))
  db.records = []
  db.timezone = 'Europe/Madrid'
  queries.length = 0
  vi.mocked(resolveAuth).mockReset()
  vi.mocked(connectDB).mockClear()
  db.collection.mockReset()
  db.collection.mockImplementation((name: string) => {
    if (name !== 'shiftrecords') throw new Error(`coleccion inesperada: ${name}`)
    return recordsCollection()
  })
  db.findBusiness.mockReset()
  db.findBusiness.mockImplementation((filter: Row) => {
    const chain = {
      select: () => chain,
      lean: async () => (filter._id === 'b1' ? { timezone: db.timezone } : null),
    }
    return chain
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/history/records: quien puede', () => {
  it('sin sesion ni clave responde 401, antes de mirar los parametros', async () => {
    vi.mocked(resolveAuth).mockResolvedValue(null)
    expect((await get('?month=mal')).status).toBe(401)
    expect(db.collection).not.toHaveBeenCalled()
  })

  it('una clave de API recibe 403 sin validar ni consultar nada', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })
    expect((await get('?month=2026-09')).status).toBe(403)
    expect((await get('?month=mal')).status).toBe(403)
    expect(db.collection).not.toHaveBeenCalled()
    expect(db.findBusiness).not.toHaveBeenCalled()
  })

  it.each(['', '?month=', '?month=2026-13', '?month=2026-00', '?month=2026-1', '?month=2026-09-01',
    '?month=2026-09&page=0', '?month=2026-09&limit=0', '?month=2026-09&limit=201', '?month=2026-09&page=1.5'])(
    'parametros mal formados (%s) responden 400 sin consultar',
    async (query) => {
      session()
      expect((await get(query)).status).toBe(400)
      expect(db.collection).not.toHaveBeenCalled()
    },
  )

  it('el negocio sale de la sesion: un businessId en la URL se ignora', async () => {
    session()
    db.records = [
      record('mio', '2026-09-10T08:00:00Z', '2026-09-10T16:00:00Z'),
      record('ajeno', '2026-09-10T08:00:00Z', '2026-09-10T16:00:00Z', { businessId: 'b2' }),
    ]
    expect(await ids('?month=2026-09&businessId=b2')).toEqual(['mio'])
  })
})

describe('GET /api/history/records: que entrega', () => {
  beforeEach(() => session())

  it('cada fila lleva solo id, empleado en minusculas e intervalo, y la consulta ya lo proyecta', async () => {
    db.records = [record('r1', '2026-09-10T08:00:00Z', '2026-09-10T16:00:00Z', { employeeId: 'ABCDEFABCDEFABCDEFABCDEF' })]
    const body = await (await get('?month=2026-09')).json()

    expect(body.data).toEqual([{
      id: 'r1',
      employeeId: 'abcdefabcdefabcdefabcdef',
      startTime: '2026-09-10T08:00:00.000Z',
      endTime: '2026-09-10T16:00:00.000Z',
    }])
    expect(body.meta).toEqual({ total: 1, page: 1, limit: 100 })
    expect(queries[0].projection).toEqual({ employeeId: 1, startTime: 1, endTime: 1 })
    expect(JSON.stringify(body)).not.toMatch(/diagnostico|sick_leave|shift-r1|closedAt|hours/)
  })

  it('un turno que cruza medianoche y mes sale en los dos meses con el intervalo entero', async () => {
    db.records = [record('noche', '2026-09-30T20:00:00Z', '2026-10-01T04:00:00Z')]
    for (const month of ['2026-09', '2026-10']) {
      const body = await (await get(`?month=${month}`)).json()
      expect(body.data).toEqual([expect.objectContaining({
        startTime: '2026-09-30T20:00:00.000Z',
        endTime: '2026-10-01T04:00:00.000Z',
      })])
    }
    expect(await ids('?month=2026-08')).toEqual([])
    expect(await ids('?month=2026-11')).toEqual([])
  })

  // Octubre de 2026: empieza en CEST (+2) y acaba en CET (+1).
  it('el mes de octubre usa la zona del negocio a los dos lados del cambio de hora', async () => {
    db.records = [
      record('antes', '2026-09-30T21:00:00Z', '2026-09-30T22:00:00Z'),
      record('primero', '2026-09-30T22:00:00Z', '2026-09-30T22:30:00Z'),
      record('ultimo', '2026-10-31T22:30:00Z', '2026-10-31T23:00:00Z'),
      record('despues', '2026-10-31T23:00:00Z', '2026-10-31T23:30:00Z'),
    ]
    expect(await ids('?month=2026-10')).toEqual(['primero', 'ultimo'])
  })

  // Marzo de 2026: empieza en CET (+1) y acaba en CEST (+2).
  it('el mes de marzo usa la zona del negocio a los dos lados del cambio de hora', async () => {
    db.records = [
      record('antes', '2026-02-28T22:00:00Z', '2026-02-28T23:00:00Z'),
      record('primero', '2026-02-28T23:00:00Z', '2026-02-28T23:30:00Z'),
      record('ultimo', '2026-03-31T21:30:00Z', '2026-03-31T22:00:00Z'),
      record('despues', '2026-03-31T22:00:00Z', '2026-03-31T22:30:00Z'),
    ]
    expect(await ids('?month=2026-03')).toEqual(['primero', 'ultimo'])
  })

  it('usa la zona guardada del negocio, y Europe/Madrid si falta', async () => {
    db.records = [record('r1', '2026-09-30T22:30:00Z', '2026-09-30T23:00:00Z')]
    db.timezone = 'Atlantic/Canary'
    expect(await ids('?month=2026-09')).toEqual(['r1'])
    db.timezone = undefined
    expect(await ids('?month=2026-09')).toEqual([])
    expect(await ids('?month=2026-10')).toEqual(['r1'])
  })

  it('entrega la copia que acaba justo en el corte de retencion y no la de un milisegundo antes', async () => {
    db.records = [
      record('vencida', '2022-12-24T08:00:00Z', '2022-12-24T11:59:59.999Z'),
      record('en-corte', '2022-12-24T08:00:00Z', '2022-12-24T12:00:00.000Z'),
    ]
    expect(await ids('?month=2022-12')).toEqual(['en-corte'])
  })

  it('pagina mas de 200 registros sin perder ni repetir, con empates ordenados por _id', async () => {
    // Desordenados a proposito y todos con el mismo inicio de dos en dos.
    db.records = Array.from({ length: 450 }, (_, index) => {
      const n = 449 - index
      const start = new Date(Date.UTC(2026, 8, 1) + Math.floor(n / 2) * 60_000)
      return record(String(n).padStart(4, '0'), start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString())
    })

    const seen: string[] = []
    for (const page of [1, 2, 3]) {
      const body = await (await get(`?month=2026-09&limit=200&page=${page}`)).json()
      expect(body.meta).toEqual({ total: 450, page, limit: 200 })
      seen.push(...body.data.map((row: Row) => row.id as string))
    }
    expect(seen).toEqual(Array.from({ length: 450 }, (_, n) => String(n).padStart(4, '0')))
  })
})
