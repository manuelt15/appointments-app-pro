import { formatInZone } from '@/lib/i18n/dates'
import type { Locale } from '@/lib/i18n/locales'
import { t } from '@/lib/i18n/translate'
import { createSheet, MARGIN, SOFT } from './pdf-sheet'

export interface HistoryRecordPdfInput {
  locale: Locale
  businessName: string
  monthLabel: string
  timeZone: string
  rows: { employee: string; start: string; end: string }[]
}

const TIME_COLUMN_WIDTH = 150

/** Registro de jornada: quién y de cuándo a cuándo. Sin sumas, tipos ni notas. */
export async function buildHistoryRecordPdf(input: HistoryRecordPdfInput) {
  const { locale, timeZone } = input
  const sheet = await createSheet()
  const { bold, contentWidth, text, heading, table } = sheet
  const instant = (value: string) => formatInZone(new Date(value), timeZone, 'EEE d MMM yyyy HH:mm', locale)

  text(input.businessName, MARGIN, sheet.cursor - 12, { size: 16, font: bold, width: contentWidth })
  sheet.advance(30)
  text(`${t(locale, 'pdf.record')} - ${input.monthLabel}`, MARGIN, sheet.cursor, { size: 11, color: SOFT })
  sheet.advance(16)
  for (const key of ['pdf.recordNoteOriginal', 'pdf.recordNoteType', 'pdf.recordNoteDaily']) {
    text(t(locale, key), MARGIN, sheet.cursor, { size: 8, color: SOFT, width: contentWidth })
    sheet.advance(11)
  }

  heading(t(locale, 'pdf.recordIntervals'))
  table(
    [
      { label: t(locale, 'history.colEmployee'), width: contentWidth - 2 * TIME_COLUMN_WIDTH },
      { label: t(locale, 'history.recordStart'), width: TIME_COLUMN_WIDTH },
      { label: t(locale, 'history.recordEnd'), width: TIME_COLUMN_WIDTH },
    ],
    input.rows.map((row) => [row.employee, instant(row.start), instant(row.end)]),
  )

  const generated = formatInZone(new Date(), timeZone, 'd MMM yyyy HH:mm', locale)
  return sheet.save(t(locale, 'pdf.generated', { date: generated }))
}
