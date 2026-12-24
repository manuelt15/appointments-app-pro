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

/** Aplica el filtro como lo haria la base. */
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

const queries: { filter: Row; options: Row; order?: Record<string, 1 | -1>; limit?: number; skip?: number }[] = []
let counts = 0
const cursorControl = {
  batchSize: 101,
  /** Se llama despues de entregar cada lote: aqui entran altas y purgas, o fallos. */
  afterBatch: (() => {}) as (batch: number) => void,
}

/**
 * Un cursor que lee por lotes la coleccion viva: cada lote sigue, en el orden
 * pedido, a la ultima fila entregada. `skip` y `countDocuments` existen solo para
 * poder afirmar que no se usan.
 */
function recordsCollection() {
  return {
    find(filter: Row, options: Row = {}) {
      const query: (typeof queries)[number] = { filter, options }
      queries.push(query)
      const cursor = {
        sort(order: Record<string, 1 | -1>) { query.order = order; return cursor },
        skip(count: number) { query.skip = count; return cursor },
        limit(count: number) { query.limit = count; return cursor },
        async toArray() {
          const ordered = (a: Row, b: Row) => {
            for (const [key, direction] of Object.entries(query.order ?? {})) {
              const result = compare(a[key], b[key]) * direction
              if (result !== 0) return result
            }
            return 0
          }
          const delivered: Row[] = []
          const max = query.limit ?? Number.POSITIVE_INFINITY
          for (let batch = 1; delivered.length < max; batch += 1) {
            const last = delivered[delivered.length - 1]
            const next = db.records
              .filter((row) => matches(row, filter) && (!last || ordered(row, last) > 0))
              .sort(ordered)
              .slice(0, Math.min(cursorControl.batchSize, max - delivered.length))
            if (next.length === 0) break
            delivered.push(...next)
            cursorControl.afterBatch(batch)
          }
          const projection = options.projection as Row | undefined
          if (!projection) return delivered
          return delivered.map((row) => Object.fromEntries(
            Object.entries(row).filter(([key]) => key === '_id' || projection[key] === 1),
          ))
        },
      }
      return cursor
    },
    async countDocuments(filter: Row) {
      counts += 1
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
  counts = 0
  cursorControl.batchSize = 101
  cursorControl.afterBatch = () => {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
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
  vi.restoreAllMocks()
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

  it.each(['', '?month=', '?month=2026-13', '?month=2026-00', '?month=2026-1', '?month=2026-09-01'])(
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
    expect(body).not.toHaveProperty('meta')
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
})

/** Registros de septiembre, desordenados y con el mismo inicio de dos en dos. */
function many(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const n = count - 1 - index
    const start = new Date(Date.UTC(2026, 8, 1) + Math.floor(n / 2) * 60_000)
    return record(String(n).padStart(5, '0'), start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString())
  })
}

const expectedIds = (count: number) => Array.from({ length: count }, (_, n) => String(n).padStart(5, '0'))
const READ_ERROR = 'No se ha podido descargar el registro de jornada.'

describe('GET /api/history/records: una sola lectura, entera o nada', () => {
  beforeEach(() => { session() })

  it('hace un solo find sobre el primario, proyectado, ordenado y acotado', async () => {
    db.records = many(3)
    await get('?month=2026-09')

    expect(queries).toEqual([{
      filter: {
        businessId: 'b1',
        startTime: { $lt: new Date('2026-09-30T22:00:00.000Z') },
        endTime: { $gt: new Date('2026-08-31T22:00:00.000Z'), $gte: new Date('2022-12-24T12:00:00.000Z') },
      },
      options: {
        projection: { employeeId: 1, startTime: 1, endTime: 1 },
        readPreference: 'primary',
        allowDiskUse: false,
        allowPartialResults: false,
        maxTimeMS: 3000,
      },
      order: { startTime: 1, _id: 1 },
      limit: 10_001,
    }])
    expect(counts).toBe(0)
  })

  it('fija el corte de retencion al empezar la peticion', async () => {
    db.findBusiness.mockImplementation(() => {
      const chain = {
        select: () => chain,
        lean: async () => {
          vi.setSystemTime(new Date('2026-12-24T12:05:00.000Z'))
          return { timezone: 'Europe/Madrid' }
        },
      }
      return chain
    })
    await get('?month=2026-09')
    expect((queries[0].filter.endTime as Row).$gte).toEqual(new Date('2022-12-24T12:00:00.000Z'))
  })

  it.each(['&page=3&limit=1', '&page=0', '&limit=0', '&limit=100000', '&page=1.5'])(
    'ignora %s: la consulta y la respuesta son las mismas',
    async (extra) => {
      db.records = many(250)
      const plain = await (await get('?month=2026-09')).json()
      const response = await get(`?month=2026-09${extra}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(plain)
      expect(queries[1]).toEqual(queries[0])
    },
  )

  it.each([201, 10_000])('entrega %i registros completos, en orden y sin repetir', async (count) => {
    db.records = many(count)
    cursorControl.batchSize = 1000
    const body = await (await get('?month=2026-09')).json()
    expect(body.data.map((row: Row) => row.id)).toEqual(expectedIds(count))
    expect(queries).toHaveLength(1)
  })

  it('con un alta y una purga a mitad del cursor no falta ninguna fila estable', async () => {
    db.records = many(450)
    cursorControl.batchSize = 100
    cursorControl.afterBatch = (batch) => {
      if (batch !== 1) return
      db.records = db.records.filter((row) => row._id !== '00000' && row._id !== '00300')
      db.records.push(record('alta-antes', '2026-08-31T23:00:00Z', '2026-09-01T00:00:00Z'))
    }
    const seen = (await (await get('?month=2026-09')).json()).data.map((row: Row) => row.id as string)

    const stable = expectedIds(450).filter((id) => id !== '00000' && id !== '00300')
    expect(seen).toEqual(expect.arrayContaining(stable))
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('con mas de 10.000 registros responde 422 con la causa y sin filas', async () => {
    db.records = many(10_001)
    cursorControl.batchSize = 1000
    const response = await get('?month=2026-09')

    expect(response.status).toBe(422)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      success: false,
      error: READ_ERROR,
      details: { reason: 'too_many_records', max: 10_000 },
    })
  })

  it.each([
    ['se agota el plazo', 'MaxTimeMSExpired: operation exceeded time limit', 0],
    ['falla la ordenacion', 'Sort exceeded memory limit', 0],
    ['falla un lote posterior', 'cursor id 42 not found', 1],
  ])('si %s responde error sin filas y sin el texto de la base', async (_, message, afterBatch) => {
    db.records = many(450)
    if (afterBatch === 0) {
      db.collection.mockImplementation(() => ({
        find: () => {
          const cursor = { sort: () => cursor, skip: () => cursor, limit: () => cursor, toArray: async () => { throw new Error(message) } }
          return cursor
        },
      }))
    } else {
      cursorControl.afterBatch = (batch) => { if (batch === afterBatch) throw new Error(message) }
    }

    const response = await get('?month=2026-09')
    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ success: false, error: READ_ERROR })
  })

  it('un fallo anterior a la consulta tambien responde sin detalle y sin cache', async () => {
    vi.mocked(connectDB).mockRejectedValueOnce(new Error('MongoServerSelectionError: host interno'))
    const response = await get('?month=2026-09')
    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(JSON.stringify(await response.json())).not.toContain('host interno')
  })
})

describe('GET /api/history/records: sin cache', () => {
  it.each([
    [200, '?month=2026-09', 'session'],
    [400, '?month=mal', 'session'],
    [401, '?month=2026-09', null],
    [403, '?month=2026-09', 'api_key'],
  ] as const)('la respuesta %i lleva no-store', async (status, query, authType) => {
    vi.mocked(resolveAuth).mockResolvedValue(authType ? { businessId: 'b1', authType } : null)
    const response = await get(query)
    expect(response.status).toBe(status)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})
