import type { Locale } from '@/lib/i18n/locales'
import { t } from '@/lib/i18n/translate'

interface HistoryRecordRow {
  id: string
  employeeId: string
  startTime: string
  endTime: string
}

/** El mismo tope que la ruta: por encima no hay registro que dar por completo. */
const MAX_RECORDS = 10_000

const isText = (value: unknown) => typeof value === 'string' && value !== ''

/** Instante tal como lo serializa la ruta; uno inexistente no sobrevive a la vuelta. */
function isInstant(value: unknown) {
  if (typeof value !== 'string') return false
  const time = Date.parse(value)
  return !Number.isNaN(time) && new Date(time).toISOString() === value
}

/** Lee el sobre de éxito entero o lanza: ninguna fila dudosa llega al PDF. */
function parseRecords(body: unknown): HistoryRecordRow[] {
  const { success, data } = (body ?? {}) as { success?: unknown; data?: unknown }
  if (success !== true || !Array.isArray(data) || data.length > MAX_RECORDS) throw new Error('records: respuesta')

  const ids = new Set<string>()
  for (const row of data as (Partial<HistoryRecordRow> | null)[]) {
    if (!row || !isText(row.id) || !isText(row.employeeId) || !isInstant(row.startTime) || !isInstant(row.endTime)) {
      throw new Error('records: fila')
    }
    ids.add(row.id!)
  }
  if (ids.size !== data.length) throw new Error('records: id repetido')
  return data as HistoryRecordRow[]
}

/** Fuente propia servida desde `public/`: ningún nombre sale a terceros. */
async function loadFont(file: string) {
  const response = await fetch(`/fonts/dejavu/${file}`)
  if (!response.ok) throw new Error(`font ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

export interface HistoryRecordDownloadInput {
  year: number
  /** 0 a 11, como en el resto del historial. */
  month: number
  locale: Locale
  businessName: string
  monthLabel: string
  timeZone: string
  employees: { _id: string; fullName: string }[]
  save: (bytes: Uint8Array, filename: string) => void
  notifyEmpty: (message: string) => void
  notifyError: (message: string) => void
}

/**
 * Descarga el registro de jornada de un mes. Sale solo de las copias cerradas: si
 * la lectura falla, no hay PDF. Los turnos editables no sirven de respaldo.
 */
export async function downloadHistoryRecord(input: HistoryRecordDownloadInput) {
  const { locale } = input
  const month = `${input.year}-${String(input.month + 1).padStart(2, '0')}`

  try {
    const response = await fetch(`/api/history/records?month=${month}`, { cache: 'no-store' })
    if (!response.ok) throw new Error(`records ${response.status}`)
    const records = parseRecords(await response.json())
    if (records.length === 0) {
      input.notifyEmpty(t(locale, 'history.recordEmpty', { month: input.monthLabel }))
      return
    }

    const names = new Map(input.employees.map((employee) => [employee._id.toLowerCase(), employee.fullName]))
    // Loaded on demand: pdf-lib is heavy and only needed here.
    const [{ buildHistoryRecordPdf }, regular, bold] = await Promise.all([
      import('@/lib/schedule/history-record-pdf'),
      loadFont('DejaVuSans.ttf'),
      loadFont('DejaVuSans-Bold.ttf'),
    ])
    const bytes = await buildHistoryRecordPdf({
      locale,
      businessName: input.businessName,
      monthLabel: input.monthLabel,
      timeZone: input.timeZone,
      fonts: { regular, bold },
      rows: records.map((record) => ({
        employee: names.get(record.employeeId) ?? t(locale, 'history.recordNameMissing'),
        start: record.startTime,
        end: record.endTime,
      })),
    })
    input.save(bytes, `registro-jornada-${month}.pdf`)
  } catch {
    input.notifyError(t(locale, 'history.recordError'))
  }
}
