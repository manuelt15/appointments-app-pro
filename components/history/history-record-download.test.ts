import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { pageTexts } from '@/lib/schedule/pdf-test-text'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({ records: [] as Record<string, unknown>[], shifts: [] as Record<string, unknown>[] }))

// La ruta real, con la base doblada: lo que se prueba es lo que llega al PDF.
vi.mock('@/lib/api/auth', () => ({
  resolveAuth: vi.fn(async () => ({ businessId: 'b1', userId: 'u1', authType: 'session' })),
}))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: {
    findOne: () => {
      const chain = { select: () => chain, lean: async () => ({ timezone: 'Europe/Madrid' }) }
      return chain
    },
  },
}))
vi.mock('@/lib/mongodb/models/Shift', () => ({
  Shift: {
    db: {
      db: {
        collection: () => ({
          find: (filter: Row) => {
            const { startTime, endTime } = filter as { startTime: { $lt: Date }; endTime: { $gt: Date; $gte: Date } }
            let rows = db.records.filter((row) => {
              const start = (row.startTime as Date).getTime()
              const end = (row.endTime as Date).getTime()
              return row.businessId === filter.businessId
                && start < startTime.$lt.getTime() && end > endTime.$gt.getTime() && end >= endTime.$gte.getTime()
            })
            const cursor = {
              sort: () => {
                rows = [...rows].sort((a, b) =>
                  (a.startTime as Date).getTime() - (b.startTime as Date).getTime()
                  || String(a._id).localeCompare(String(b._id)))
                return cursor
              },
              skip: (count: number) => { rows = rows.slice(count); return cursor },
              limit: (count: number) => { rows = rows.slice(0, count); return cursor },
              toArray: async () => rows,
            }
            return cursor
          },
          countDocuments: async () => db.records.length,
        }),
      },
    },
  },
}))

import { GET } from '@/app/api/history/records/route'
import { downloadHistoryRecord, type HistoryRecordDownloadInput } from './history-record-download'

const ORIGINAL = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const SUBSTITUTE = 'bbbbbbbbbbbbbbbbbbbbbbbb'

function record(id: string, employeeId: string, start: string, end: string, extra: Row = {}): Row {
  return { _id: id, businessId: 'b1', employeeId, startTime: new Date(start), endTime: new Date(end), ...extra }
}

const requested: string[] = []

async function serve(url: string) {
  requested.push(url)
  // La fuente la sirve la propia app desde `public/`.
  if (url.startsWith('/fonts/')) return new Response(new Uint8Array(readFileSync(`public${url}`)))
  const parsed = new URL(url, 'http://localhost')
  // El cuadrante editable responde de verdad: si la descarga lo usara, se veria.
  if (parsed.pathname === '/api/shifts') {
    return Response.json({ data: db.shifts, meta: { total: db.shifts.length, page: 1, limit: 200 } })
  }
  return GET(new NextRequest(parsed))
}

/** Sustituye la respuesta del registro; el resto de peticiones sigue igual. */
function recordsAnswer(response: () => Response) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.startsWith('/api/history/records')) return serve(url)
    requested.push(url)
    return response()
  }))
}

const save = vi.fn<HistoryRecordDownloadInput['save']>()
const notifyEmpty = vi.fn<HistoryRecordDownloadInput['notifyEmpty']>()
const notifyError = vi.fn<HistoryRecordDownloadInput['notifyError']>()

const download = (input: Partial<HistoryRecordDownloadInput> = {}) => downloadHistoryRecord({
  year: 2026,
  month: 8,
  locale: 'es',
  businessName: 'Shift SL',
  monthLabel: 'septiembre 2026',
  timeZone: 'Europe/Madrid',
  employees: [
    { _id: ORIGINAL, fullName: 'Lucía Original' },
    { _id: SUBSTITUTE, fullName: 'Pablo Sustituto' },
  ],
  save,
  notifyEmpty,
  notifyError,
  ...input,
})

/** Las lineas dibujadas en todo el documento guardado. */
async function saved() {
  expect(save).toHaveBeenCalledTimes(1)
  const pages = await pageTexts(save.mock.calls[0][0])
  return pages.flatMap((page) => [...page.matchAll(/^(.*) Tj$/gm)].map((match) => match[1]))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'))
  db.records = [record('r1', ORIGINAL, '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z')]
  db.shifts = []
  requested.length = 0
  save.mockReset()
  notifyEmpty.mockReset()
  notifyError.mockReset()
  vi.stubGlobal('fetch', vi.fn(serve))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('descarga del registro de jornada', () => {
  it.each([
    ['reasignado y con otras horas', [{
      _id: 'shift-r1', employeeId: SUBSTITUTE, type: 'shift',
      startTime: '2026-09-10T10:00:00.000Z', endTime: '2026-09-10T12:00:00.000Z',
    }]],
    ['borrado', []],
  ])('con el turno vivo %s, el PDF lleva el nombre y el intervalo originales', async (_, shifts) => {
    db.shifts = shifts
    await download()

    const lines = await saved()
    expect(lines).toEqual(expect.arrayContaining(['Lucía Original', 'jue 10 sep 2026 09:00', 'jue 10 sep 2026 17:00']))
    expect(lines.join('\n')).not.toMatch(/Sustituto|12:00|14:00/)
    expect(requested.some((url) => url.startsWith('/api/shifts'))).toBe(false)
  })

  it('pide el mes una sola vez, sin paginar ni caché, y guarda el fichero', async () => {
    await download()
    expect(requested.filter((url) => url.startsWith('/api/'))).toEqual(['/api/history/records?month=2026-09'])
    expect(fetch).toHaveBeenCalledWith('/api/history/records?month=2026-09', { cache: 'no-store' })
    expect(save.mock.calls[0]?.[1]).toBe('registro-jornada-2026-09.pdf')
    expect(notifyEmpty).not.toHaveBeenCalled()
    expect(notifyError).not.toHaveBeenCalled()
  })

  it('encuentra el nombre aunque el id se guardara en mayúsculas', async () => {
    db.records = [record('r1', ORIGINAL.toUpperCase(), '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z')]
    await download()
    expect(await saved()).toContain('Lucía Original')
  })

  it('sin ficha del empleado escribe que el nombre no está disponible', async () => {
    await download({ employees: [] })
    expect(await saved()).toContain('Nombre no disponible')
  })

  it('no lleva notas, tipo ni suma de horas aunque la copia los tuviera', async () => {
    db.records = [record('r1', ORIGINAL, '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z', {
      notes: 'diagnostico privado', type: 'sick_leave', hours: 8,
    })]
    await download()
    expect((await saved()).join('\n')).not.toMatch(/diagnostico|sick_leave|Baja|Horas|\b8 h\b|Total/)
  })

  /** `count` registros de septiembre, cada uno de una persona distinta. */
  function people(count: number) {
    db.records = Array.from({ length: count }, (_, index) => record(
      String(index).padStart(5, '0'),
      `id-${String(index).padStart(5, '0')}`,
      '2026-09-10T07:00:00Z',
      '2026-09-10T15:00:00Z',
    ))
    return db.records.map((row) => ({ _id: row.employeeId as string, fullName: `Persona ${row._id}` }))
  }

  it.each([201, 10_000])('con %i registros los imprime todos, en orden y sin repetir', async (count) => {
    const employees = people(count)
    await download({ employees })

    expect(requested.filter((url) => url.startsWith('/api/'))).toHaveLength(1)
    expect((await saved()).filter((line) => line.startsWith('Persona '))).toEqual(employees.map((e) => e.fullName))
  }, 30_000)

  const failed = () => {
    expect(save).not.toHaveBeenCalled()
    expect(notifyEmpty).not.toHaveBeenCalled()
    expect(notifyError).toHaveBeenCalledExactlyOnceWith('No se ha podido descargar el registro de jornada.')
    expect(requested.some((url) => url.startsWith('/api/shifts'))).toBe(false)
  }

  it('con 10.001 registros no guarda nada', async () => {
    await download({ employees: people(10_001) })
    failed()
  }, 30_000)

  it.each([401, 422, 500])('una respuesta %i no guarda nada ni recurre a los turnos', async (status) => {
    recordsAnswer(() => Response.json({ success: false, error: 'boom' }, { status }))
    await download()
    failed()
  })

  const row = { id: 'r1', employeeId: ORIGINAL, startTime: '2026-09-10T07:00:00.000Z', endTime: '2026-09-10T15:00:00.000Z' }
  const ok = (data: unknown) => ({ success: true, data })

  it.each([
    ['no es JSON', 'no'],
    ['es nulo', null],
    ['no dice que fue bien', { data: [row] }],
    ['dice que fue mal', { success: false, data: [] }],
    ['no trae lista', ok({ rows: [row] })],
    ['trae una fila nula', ok([row, null])],
    ['trae una fila sin id', ok([{ ...row, id: undefined }])],
    ['trae una fila sin empleado', ok([{ ...row, employeeId: 7 }])],
    ['trae un inicio inválido', ok([{ ...row, startTime: 'ayer' }])],
    ['trae un fin que no existe', ok([{ ...row, endTime: '2026-02-30T15:00:00.000Z' }])],
    ['trae un fin nulo', ok([{ ...row, endTime: null }])],
    ['repite un id', ok([row, row])],
    ['se pasa de filas', ok(Array.from({ length: 10_001 }, (_, index) => ({ ...row, id: String(index) })))],
  ])('un 200 que %s no guarda nada', async (_, body) => {
    recordsAnswer(() => body === 'no' ? new Response('<html>') : Response.json(body))
    await download()
    failed()
  }, 30_000)

  it('un mes sin registros avisa y no genera ni guarda nada', async () => {
    db.records = []
    db.shifts = [{ _id: 's1', employeeId: ORIGINAL, startTime: '2026-09-10T07:00:00Z', endTime: '2026-09-10T15:00:00Z' }]
    await download()

    expect(notifyEmpty).toHaveBeenCalledWith('No hay registros cerrados en septiembre 2026.')
    expect(save).not.toHaveBeenCalled()
    expect(requested.some((url) => url.startsWith('/api/shifts'))).toBe(false)
  })

  it('un fallo de red se cuenta con el texto propio, en el idioma de la sesión', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await download({ locale: 'en' })
    expect(notifyError).toHaveBeenCalledWith('The working-time record could not be downloaded.')
    expect(save).not.toHaveBeenCalled()
  })

  const FONT_URLS = ['/fonts/dejavu/DejaVuSans.ttf', '/fonts/dejavu/DejaVuSans-Bold.ttf']

  it('pide la fuente a la propia app, y solo si hay filas', async () => {
    await download()
    expect(requested.filter((url) => url.startsWith('/fonts/')).sort()).toEqual([...FONT_URLS].sort())

    requested.length = 0
    db.records = []
    await download()
    expect(requested).toEqual(['/api/history/records?month=2026-09'])
  })

  it('imprime distintos y fieles los nombres que antes se confundían', async () => {
    db.records = [
      record('r1', ORIGINAL, '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z'),
      record('r2', SUBSTITUTE, '2026-09-11T07:00:00Z', '2026-09-11T15:00:00Z'),
    ]
    await download({ employees: [
      { _id: ORIGINAL, fullName: 'Łukasz Nowak' },
      { _id: SUBSTITUTE, fullName: 'Žukasz Nowak' },
    ] })
    expect(await saved()).toEqual(expect.arrayContaining(['Łukasz Nowak', 'Žukasz Nowak']))
  })

  it('un nombre no representable anula el PDF entero', async () => {
    db.records = [
      record('r1', ORIGINAL, '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z'),
      record('r2', SUBSTITUTE, '2026-09-11T07:00:00Z', '2026-09-11T15:00:00Z'),
    ]
    await download({ employees: [
      { _id: ORIGINAL, fullName: 'Łukasz Nowak' },
      { _id: SUBSTITUTE, fullName: '王伟' },
    ] })
    failed()
  })

  /** Un mes con dos personas, una de ellas con el nombre que se pruebe. */
  const mixedMonth = (name: string) => {
    db.records = [
      record('r1', ORIGINAL, '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z'),
      record('r2', SUBSTITUTE, '2026-09-11T07:00:00Z', '2026-09-11T15:00:00Z'),
    ]
    return download({ employees: [
      { _id: ORIGINAL, fullName: 'Lucía Original' },
      { _id: SUBSTITUTE, fullName: name },
    ] })
  }

  it('una marca que no se compone con su letra anula el PDF entero', async () => {
    await mixedMonth('J\u030Cán Kowalski')
    failed()
  })

  it('el mismo mes sin la marca suelta se guarda', async () => {
    await mixedMonth('Ján Kowalski')
    expect(await saved()).toEqual(expect.arrayContaining(['Lucía Original', 'Ján Kowalski']))
    expect(notifyError).not.toHaveBeenCalled()
  })

  it('una marca suelta en el nombre del negocio no bloquea la descarga', async () => {
    await download({ businessName: 'Bar J\u030Can' })
    expect(await saved()).toContain('Bar J?an')
    expect(notifyError).not.toHaveBeenCalled()
  })

  it.each(FONT_URLS)('si %s no llega bien no guarda nada', async (font) => {
    for (const answer of [
      () => new Response('no', { status: 404 }),
      () => new Response('<html>entrar</html>'),
      () => { throw new TypeError('Failed to fetch') },
    ]) {
      notifyError.mockReset()
      vi.stubGlobal('fetch', vi.fn(async (url: string) => url === font ? answer() : serve(url)))
      await download()
      failed()
    }
  })

  it('una fuente con respuesta de error no se usa aunque traiga bytes válidos', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const response = await serve(url)
      return url.startsWith('/fonts/') ? new Response(await response.arrayBuffer(), { status: 500 }) : response
    }))
    await download()
    failed()
  })
})
