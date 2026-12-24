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
        collection: () => {
          const matching = (filter: Row) => db.records.filter((row) => {
            const { startTime, endTime } = filter as { startTime: { $lt: Date }; endTime: { $gt: Date; $gte: Date } }
            const start = (row.startTime as Date).getTime()
            const end = (row.endTime as Date).getTime()
            return row.businessId === filter.businessId
              && start < startTime.$lt.getTime() && end > endTime.$gt.getTime() && end >= endTime.$gte.getTime()
          })
          return {
            find: (filter: Row) => {
              let rows = matching(filter)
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
            countDocuments: async (filter: Row) => matching(filter).length,
          }
        },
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
let failingPage = 0
let overlap = false

async function serve(url: string) {
  requested.push(url)
  const parsed = new URL(url, 'http://localhost')
  // El cuadrante editable responde de verdad: si la descarga lo usara, se veria.
  if (parsed.pathname === '/api/shifts') {
    return Response.json({ data: db.shifts, meta: { total: db.shifts.length, page: 1, limit: 200 } })
  }
  const page = Number(parsed.searchParams.get('page'))
  if (page === failingPage) return Response.json({ success: false, error: 'boom' }, { status: 500 })
  const response = await GET(new NextRequest(parsed))
  if (!overlap || page === 1) return response
  // Un alta entre dos paginas desplaza las filas: la segunda repite la ultima de la primera.
  const body = await response.json()
  const first = await (await GET(new NextRequest(new URL(url.replace(`page=${page}`, 'page=1'), 'http://localhost')))).json()
  return Response.json({ ...body, data: [first.data[first.data.length - 1], ...body.data] })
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
  failingPage = 0
  overlap = false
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

  it('guarda el fichero con el mes pedido', async () => {
    await download()
    expect(requested).toEqual(['/api/history/records?month=2026-09&limit=200&page=1'])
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

  it('con más de 200 registros pide todas las páginas y no pierde ni repite, aunque se solapen', async () => {
    db.records = Array.from({ length: 250 }, (_, index) => record(
      String(index).padStart(3, '0'),
      `id-${String(index).padStart(3, '0')}`,
      '2026-09-10T07:00:00Z',
      '2026-09-10T15:00:00Z',
    ))
    overlap = true
    const employees = db.records.map((row) => ({ _id: row.employeeId as string, fullName: `Persona ${row._id}` }))
    await download({ employees })

    expect(requested).toHaveLength(2)
    expect((await saved()).filter((line) => line.startsWith('Persona '))).toEqual(employees.map((e) => e.fullName))
  })

  it('un mes sin registros avisa y no genera ni guarda nada', async () => {
    db.records = []
    db.shifts = [{ _id: 's1', employeeId: ORIGINAL, startTime: '2026-09-10T07:00:00Z', endTime: '2026-09-10T15:00:00Z' }]
    await download()

    expect(notifyEmpty).toHaveBeenCalledWith('No hay registros cerrados en septiembre 2026.')
    expect(save).not.toHaveBeenCalled()
    expect(requested.some((url) => url.startsWith('/api/shifts'))).toBe(false)
  })

  it('si falla la segunda página falla entera, sin PDF parcial y sin recurrir a los turnos', async () => {
    db.records = Array.from({ length: 250 }, (_, index) =>
      record(String(index).padStart(3, '0'), ORIGINAL, '2026-09-10T07:00:00Z', '2026-09-10T15:00:00Z'))
    failingPage = 2
    await download()

    expect(requested).toHaveLength(2)
    expect(requested.every((url) => url.startsWith('/api/history/records?'))).toBe(true)
    expect(save).not.toHaveBeenCalled()
    expect(notifyError).toHaveBeenCalledWith('No se ha podido descargar el registro de jornada.')
  })

  it('un fallo de red se cuenta con el texto propio, en el idioma de la sesión', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await download({ locale: 'en' })
    expect(notifyError).toHaveBeenCalledWith('The working-time record could not be downloaded.')
    expect(save).not.toHaveBeenCalled()
  })
})
