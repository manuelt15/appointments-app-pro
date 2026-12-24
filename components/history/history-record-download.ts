import type { Locale } from '@/lib/i18n/locales'
import { t } from '@/lib/i18n/translate'
import { collectPaginatedResults } from '@/lib/shifts/pagination'

interface HistoryRecordRow {
  id: string
  employeeId: string
  startTime: string
  endTime: string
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
    const results = await collectPaginatedResults<HistoryRecordRow>(async (page) => {
      const params = new URLSearchParams({ month, limit: '200', page: String(page) })
      const response = await fetch(`/api/history/records?${params}`)
      if (!response.ok) throw new Error(`records ${response.status}`)
      return response.json()
    })
    const records = [...new Map(results.map((record) => [record.id, record])).values()]
    if (records.length === 0) {
      input.notifyEmpty(t(locale, 'history.recordEmpty', { month: input.monthLabel }))
      return
    }

    const names = new Map(input.employees.map((employee) => [employee._id.toLowerCase(), employee.fullName]))
    // Loaded on demand: pdf-lib is heavy and only needed here.
    const { buildHistoryRecordPdf } = await import('@/lib/schedule/history-record-pdf')
    const bytes = await buildHistoryRecordPdf({
      locale,
      businessName: input.businessName,
      monthLabel: input.monthLabel,
      timeZone: input.timeZone,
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
