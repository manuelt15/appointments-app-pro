import { formatDate } from '@/lib/i18n/dates'
import type { Locale } from '@/lib/i18n/locales'
import { t } from '@/lib/i18n/translate'
import { createSheet, LINE, MARGIN, ROW_HEIGHT, SOFT } from './pdf-sheet'

export interface HistoryPdfInput {
  locale: Locale
  businessName: string
  monthLabel: string
  filters: string[]
  summary: { label: string; value: string }[]
  employees: { name: string; color: string; shifts: number; hours: string; days: number; absences: number }[]
  entries: { date: string; employee: string; time: string; hours: string; type: string; notes: string }[]
}

export async function buildHistoryPdf(input: HistoryPdfInput) {
  const { locale } = input
  const sheet = await createSheet()
  const { bold, contentWidth, text, heading, table } = sheet

  // Title block
  text(input.businessName, MARGIN, sheet.cursor - 12, { size: 16, font: bold, width: contentWidth })
  sheet.advance(30)
  text(`${t(locale, 'pdf.history')} - ${input.monthLabel}`, MARGIN, sheet.cursor, { size: 11, color: SOFT })
  sheet.advance(14)
  text(input.filters.join('  ·  '), MARGIN, sheet.cursor, { size: 8, color: SOFT, width: contentWidth })
  sheet.advance(16)

  // Summary tiles
  const gap = 8
  const tileWidth = (contentWidth - gap * (input.summary.length - 1)) / input.summary.length
  input.summary.forEach((tile, index) => {
    const x = MARGIN + index * (tileWidth + gap)
    sheet.page.drawRectangle({ x, y: sheet.cursor - 46, width: tileWidth, height: 46, borderColor: LINE, borderWidth: 0.8 })
    text(tile.label, x + 8, sheet.cursor - 14, { size: 7.5, color: SOFT, width: tileWidth - 16 })
    text(tile.value, x + 8, sheet.cursor - 36, { size: 15, font: bold, width: tileWidth - 16 })
  })
  sheet.advance(62)

  heading(t(locale, 'history.byEmployee'))
  if (input.employees.length === 0) {
    text(t(locale, 'history.nobodyWorked', { month: input.monthLabel }), MARGIN, sheet.cursor - 12, { color: SOFT })
    sheet.advance(ROW_HEIGHT)
  } else {
    table(
      [
        { label: t(locale, 'history.colEmployee'), width: contentWidth - 4 * 80 },
        { label: t(locale, 'history.colShifts'), width: 80, align: 'right' },
        { label: t(locale, 'history.colHours'), width: 80, align: 'right' },
        { label: t(locale, 'history.colDaysWorked'), width: 80, align: 'right' },
        { label: t(locale, 'history.colAbsences'), width: 80, align: 'right' },
      ],
      input.employees.map((row) => [row.name, String(row.shifts), row.hours, String(row.days), String(row.absences)]),
      input.employees.map((row) => row.color)
    )
  }

  heading(`${t(locale, 'history.allEntries')} (${input.entries.length})`)
  if (input.entries.length === 0) {
    text(t(locale, 'history.noEntries', { month: input.monthLabel }), MARGIN, sheet.cursor - 12, { color: SOFT })
  } else {
    table(
      [
        { label: t(locale, 'history.colDate'), width: 72 },
        { label: t(locale, 'history.colEmployee'), width: 112 },
        { label: t(locale, 'history.colTime'), width: 92 },
        { label: t(locale, 'history.colHours'), width: 44, align: 'right' },
        { label: t(locale, 'history.colType'), width: 66 },
        { label: t(locale, 'history.colNotes'), width: contentWidth - 386 },
      ],
      input.entries.map((entry) => [entry.date, entry.employee, entry.time, entry.hours, entry.type, entry.notes])
    )
  }

  return sheet.save(t(locale, 'pdf.generated', { date: formatDate(new Date(), 'd MMM yyyy HH:mm', locale) }))
}
